import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, copyFile, cp, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { json as parseJSON } from "node:stream/consumers";
import { after, before } from "node:test";

const project = resolve(import.meta.dirname, "../..");
const backend = process.env.PI_MD_TEST_BACKEND ?? "node";
assert.ok(["node", "rust"].includes(backend), "PI_MD_TEST_BACKEND must be node or rust");
export const rust = backend === "rust";
export const note = "中文 目录/同名.md";
export const image = "中文 目录/图 片.svg";
export const posix = (path) => path.replaceAll("\\", "/");

// Build once. Cargo can prune the copied lockfile without touching the desktop crate.
let binary;
if (rust) {
  let build;
  before(async () => {
    build = await mkdtemp(join(tmpdir(), "pi-md-build-"));
    await cp(join(import.meta.dirname, "rust"), build, { recursive: true });
    await copyFile(join(project, "src-tauri/src/server.rs"), join(build, "server.rs"));
    await copyFile(join(project, "src-tauri/Cargo.lock"), join(build, "Cargo.lock"));
    await mkdir(join(build, "resources/dist"), { recursive: true });
    await copyFile(join(project, "index.html"), join(build, "resources/dist/index.html"));
    execFileSync("cargo", ["build", "--quiet", "--target-dir", "target"], {
      cwd: build, stdio: "inherit", timeout: 600_000,
    });
    binary = join(build, "target/debug/pi-md-api-test" + (process.platform === "win32" ? ".exe" : ""));
  });
  after(async () => {
    if (build) await rm(build, { recursive: true, force: true, maxRetries: 3 });
  });
}

async function portOf(child) {
  const lines = createInterface({ input: child.stdout, signal: AbortSignal.timeout(10_000) });
  for await (const line of lines) {
    const match = /^\[pi-md\] open +http:\/\/127\.0\.0\.1:(\d+)$/.exec(line);
    if (match) return Number(match[1]);
  }
  throw new Error(`${backend} server did not report its loopback port`);
}

export async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-md-api-")));
  const root = join(dir, "临时 库");
  const outside = join(dir, "库外.md");
  const standalone = join(dir, "独立");
  const next = join(dir, "新库");
  const readonly = join(root, "只读.md");
  let child;
  t.after(async () => {
    if (child?.kill()) await once(child, "close");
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

  const token = randomUUID();
  child = rust
    ? spawn(binary, [root, standalone, next], { cwd: dir })
    : spawn(process.execPath, [join(project, "server.mjs"), root, "--no-open", "--hostname=127.0.0.1", "--port=0"], {
        cwd: dir, env: { ...process.env, PI_MD_CONTROL_TOKEN: token },
      });
  child.stderr.pipe(process.stderr);
  await once(child, "spawn");
  const port = await portOf(child);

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
  const switchRoot = () => rust
    ? child.stdin.write("switch\n")
    : json("root", { root: next }, 200, undefined, { "x-pi-md-token": token });
  const info = await json("info");
  assert.equal(info.root, root);
  assert.equal(info.name, basename(root));
  return { root, outside, standalone, next, readonly, http, json, read, switchRoot };
}
