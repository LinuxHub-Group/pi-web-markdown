import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, copyFile, cp, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { json as parseJSON } from "node:stream/consumers";
import { after, before } from "node:test";
import { buildServer } from "../../server.mjs";

const project = resolve(import.meta.dirname, "../..");
const backend = process.env.PI_MD_TEST_BACKEND ?? "node";
assert.ok(["node", "rust"].includes(backend), "PI_MD_TEST_BACKEND must be node or rust");
export const rust = backend === "rust";
export const note = "中文 目录/同名.md";
export const image = "中文 目录/图 片.svg";
export const posix = (path) => path.replaceAll("\\", "/");

// Build once per suite, not once per child. Never delete a caller's Cargo cache.
let binary, build;
before(async () => {
  if (!process.env.CARGO_TARGET_DIR) build = await mkdtemp(join(tmpdir(), "pi-md-build-"));
  binary = buildServer({ desktop: rust, targetDir: build });
});
after(async () => {
  if (build) await rm(build, { recursive: true, force: true, maxRetries: 3 });
});

async function portOf(lines) {
  const timeout = AbortSignal.timeout(10_000);
  const stop = () => lines.close();
  timeout.addEventListener("abort", stop);
  try {
    for await (const line of lines) {
      const match = /^\[pi-md\] open +http:\/\/127\.0\.0\.1:(\d+)$/.exec(line);
      if (match) return Number(match[1]);
    }
    throw new Error(`${backend} server did not report its loopback port`);
  } finally {
    timeout.removeEventListener("abort", stop);
  }
}

export async function fixture(t, { single = false, recoveryVolume } = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-md-api-")));
  const root = join(dir, "临时 库");
  const outside = join(dir, "库外.md");
  const standalone = join(dir, "独立");
  const next = join(dir, "新库");
  const readonly = join(root, "只读.md");
  let dataDir = join(dir, "app-data");
  let child, external;
  t.after(async () => {
    if (child?.kill()) await once(child, "close");
    if (external) await rm(external, { recursive: true, force: true, maxRetries: 3 });
    await chmod(readonly, 0o600).catch(() => {});
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  await cp(join(project, "sample-notes"), root, {
    recursive: true,
    filter: async path => !(await lstat(path)).isSymbolicLink(),
  });
  await mkdir(join(root, "中文 目录"));
  await copyFile(join(root, "assets/demo.svg"), join(root, image));
  await writeFile(join(root, note), "![示例](./图%20片.svg)\n");
  await writeFile(join(root, "同名.md"), "另一篇\n");
  await writeFile(join(root, "记录.txt"), "原文");
  await writeFile(join(root, ".hidden"), "hidden");
  await writeFile(readonly, "只读");
  await chmod(readonly, 0o444);
  await writeFile(outside, "库外");
  await mkdir(standalone);
  await writeFile(join(standalone, "独立.md"), "独立");
  await mkdir(next);
  await writeFile(join(next, "新.md"), "新库");

  if (recoveryVolume) {
    external = await mkdtemp(join(recoveryVolume, "pi-md-api-recovery-"));
    dataDir = await realpath(external);
  } else {
    await mkdir(dataDir);
  }
  const token = randomUUID();
  const args = rust ? [root, standalone, next] : [root, "--no-open", "--hostname=127.0.0.1", "--port=0"];
  if (rust && single) args.push("single");
  child = spawn(binary, args, {
    cwd: dir,
    env: { ...process.env, PI_MD_DATA_DIR: dataDir, PI_MD_CONTROL_TOKEN: token, PI_MD_EXIT_ON_STDIN_CLOSE: "1" },
  });
  child.stderr.pipe(process.stderr);
  await once(child, "spawn");
  const port = await portOf(createInterface({ input: child.stdout }));

  // No caller-supplied origin, redirects, proxy or connection to a running app.
  function http(path, { body, headers, signal = AbortSignal.timeout(10_000) } = {}) {
    assert.equal(child.exitCode ?? child.signalCode, null, "test server exited");
    return new Promise((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port, agent: false, path: `/api/${path}`, signal,
        method: body === undefined ? "GET" : "POST", headers,
      }, resolve);
      req.on("error", reject);
      req.end(body);
    });
  }

  async function json(path, payload, status = 200, code, headers = {}) {
    const res = await http(path, {
      body: JSON.stringify(payload), headers: { "content-type": "application/json", ...headers },
    });
    assert.equal(res.statusCode, status, `${path}: HTTP ${res.statusCode}, expected ${status}`);
    assert.match(res.headers["content-type"], /^application\/json/);
    assert.equal(res.headers["cache-control"], "no-store");
    const data = await parseJSON(res);
    if (status >= 400) assert.ok(data.error);
    if (code) assert.equal(data.code, code);
    return data;
  }

  const read = (path, status) => json(`file?path=${encodeURIComponent(path)}`, undefined, status);
  async function switchRoot() {
    if (!rust) return json("root", { root: next }, 200, undefined, { "x-pi-md-token": token });
    // Wait until set_root has actually finished, even when a test has no SSE subscription.
    const lines = createInterface({ input: child.stdout, signal: AbortSignal.timeout(10_000) });
    child.stdin.write("switch\n");
    for await (const line of lines) {
      if (line === "[pi-md] switched") return;
    }
    throw new Error("Desktop host did not confirm the root switch");
  }
  const info = await json("info");
  assert.equal(info.root, root);
  assert.equal(info.name, basename(root));
  return { root, outside, standalone, next, readonly, dataDir, http, json, read, switchRoot };
}
