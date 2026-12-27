import assert from "node:assert/strict";
import { access, constants, readFile, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { buffer, json as parseJSON } from "node:stream/consumers";
import test from "node:test";
import { fixture, image, note, posix, rust } from "./fixture.mjs";

const media = (path) => `files/${path.split("/").map(encodeURIComponent).join("/")}?type=read`;
const disk = (path) => readFile(path, "utf8");
const jsonHeaders = { "content-type": "application/json" };

test("info, tree and file: copied samples, UTF-8 paths, distinct same-name notes", async (t) => {
  const { root, json, read } = await fixture(t);
  const tree = await json("tree");
  assert.equal(tree.root, root);
  assert.equal(tree.name, basename(root));
  assert.ok(!tree.entries.some(e => e.name === ".hidden"));
  const folder = tree.entries.find(e => e.path === "中文 目录");
  assert.equal(folder.type, "dir");
  assert.equal(folder.name, basename(folder.path));
  const file = folder.children.find(e => e.path === note);
  assert.equal(file.type, "file");
  assert.equal(file.name, "同名.md");
  assert.equal(file.size, (await stat(join(root, note))).size);
  const data = await read(note);
  assert.equal(data.path, note);
  assert.equal(data.abs, posix(join(root, note)));
  assert.equal(data.dir, posix(join(root, dirname(note))));
  assert.equal(data.name, file.name);
  assert.equal(data.kind, "markdown");
  assert.equal(data.language, "markdown");
  assert.equal(data.content, "![示例](./图%20片.svg)\n");
  assert.equal(data.size, Buffer.byteLength(data.content));
  assert.ok(Number.isFinite(data.mtime) && data.mtime > 0);
  assert.equal((await read("同名.md")).content, "另一篇\n");
  assert.equal((await read("README.md")).content, await disk(join(root, "README.md")));
  await read(folder.path, 400);
  await read("missing.md", 404);
});

test("files: relative SVG, encoded segments, byte ranges and missing asset", async (t) => {
  const { root, read, http } = await fixture(t);
  const meta = await read(image);
  assert.equal(meta.kind, "image");
  assert.ok(!("content" in meta));
  const expected = await readFile(join(root, "assets/demo.svg"));
  const full = await http(media(image));
  assert.equal(full.statusCode, 200);
  assert.equal(full.headers["content-type"], "image/svg+xml");
  assert.equal(full.headers["accept-ranges"], "bytes");
  assert.deepEqual(await buffer(full), expected);
  const range = (bytes) => http(media(image), { headers: { range: `bytes=${bytes}` } });
  const part = await range("1-7");
  assert.equal(part.statusCode, 206);
  assert.equal(part.headers["content-range"], `bytes 1-7/${expected.length}`);
  assert.deepEqual(await buffer(part), expected.subarray(1, 8));
  const invalid = await range(`${expected.length}-`);
  assert.equal(invalid.statusCode, 416);
  assert.equal(invalid.headers["content-range"], `bytes */${expected.length}`);
  assert.equal((await http(media("missing.svg"))).statusCode, 404);
});

test("file: manual JSON saves persist Markdown and text, reject invalid writes", async (t) => {
  const { root, read, json } = await fixture(t);
  for (const path of [note, "记录.txt"]) {
    const content = `# 保存 ${path}\n`;
    const saved = await json("file", { path, content });
    assert.equal(saved.ok, true);
    assert.equal(saved.size, Buffer.byteLength(content));
    assert.ok(Number.isFinite(saved.mtime) && saved.mtime > 0);
    assert.equal(await disk(join(root, path)), content);
    const data = await read(path);
    assert.equal(data.kind, path === note ? "markdown" : "text");
    assert.equal(data.content, content);
  }
  await json("file", { path: note }, 400);
  await json("file", { path: "missing.md", content: "" }, 404);
  await json("file", { path: image, content: "" }, 415);
  await json("file", { path: note, content: "" }, 415, undefined, { "content-type": "text/plain" });
  assert.equal(await disk(join(root, note)), `# 保存 ${note}\n`);
});

test("file: binary and oversized reads omit content; oversized save leaves the original intact", async (t) => {
  const { root, read, json } = await fixture(t);
  const tooBig = 4 * 1024 * 1024 + 1;
  await writeFile(join(root, "binary.bin"), Buffer.of(0));
  await truncate(join(root, "cheatsheet.md"), tooBig);
  for (const [path, kind] of [["binary.bin", "binary"], ["cheatsheet.md", "toolarge"]]) {
    const data = await read(path);
    assert.equal(data.kind, kind);
    assert.ok(!("content" in data));
  }
  await json("file", { path: "记录.txt", content: "a".repeat(tooBig) }, 413);
  assert.equal(await disk(join(root, "记录.txt")), "原文");
});

test("file: read-only copy remains readable after denied save", async (t) => {
  const { readonly, read, json } = await fixture(t);
  const path = basename(readonly);
  assert.equal((await read(path)).content, "只读");
  if (await access(readonly, constants.W_OK).then(() => true, () => false)) {
    return t.skip("Current user/filesystem can write despite chmod 0444");
  }
  await json("file", { path, content: "修改" }, 500);
  assert.equal(await disk(readonly), "只读");
});

test("mkdir/create/rename/delete: conflicts, case-only rename and recursive deletion", async (t) => {
  const { root, json, read } = await fixture(t);
  const dir = "新 目录";
  const path = `${dir}/note.md`;
  const other = `${dir}/other.md`;
  assert.deepEqual(await json("mkdir", { path: dir }), { ok: true, path: dir, type: "dir" });
  assert.deepEqual(await json("create", { path }), { ok: true, path, type: "file" });
  assert.equal(await disk(join(root, path)), "");
  await json("file", { path, content: "正文" });
  await json("create", { path }, 409, "exists");
  await json("mkdir", { path: dir }, 409, "exists");
  await json("create", { path: other });
  await json("rename", { path, name: "other.md" }, 409, "exists");
  assert.equal(await disk(join(root, other)), "");
  assert.deepEqual(await json("delete", { path: other }), { ok: true, path: other, type: "file" });
  await read(other, 404);
  assert.deepEqual(await json("rename", { path, name: "Note.md" }),
    { ok: true, from: path, to: `${dir}/Note.md` });
  assert.deepEqual(await json("rename", { path: dir, name: "归档" }),
    { ok: true, from: dir, to: "归档" });
  assert.equal(await disk(join(root, "归档/Note.md")), "正文");
  assert.deepEqual(await json("delete", { path: "归档" }), { ok: true, path: "归档", type: "dir" });
  await assert.rejects(stat(join(root, "归档")), { code: "ENOENT" });
  await json("delete", { path: "归档" }, 404, "not_found");
});

test("entry errors: JSON only, invalid names/parents and protected root", async (t) => {
  const { json, http } = await fixture(t);
  for (const operation of ["create", "mkdir", "rename", "delete"]) {
    await json(operation, {}, 415, "bad_content_type", { "content-type": "text/plain" });
    const res = await http(operation, { body: "{", headers: jsonHeaders });
    assert.equal(res.statusCode, 400);
    assert.equal((await parseJSON(res)).code, "invalid_json");
  }
  for (const path of ["", "..", "../越界.md", ".hidden.md", " bad", "bad.", "a?b", "NUL.txt", "com1"]) {
    await json("create", { path }, 400, "invalid_name");
  }
  await json("rename", { path: note, name: "a/b" }, 400, "invalid_name");
  await json("create", { path: "missing/file.md" }, 404, "not_found");
  await json("create", { path: `${note}/child` }, rust ? 400 : 404, rust ? "invalid_parent" : "not_found");
  await json("delete", {}, 400, "invalid_path");
  await json("rename", { path: ".", name: "变更" }, 403, "forbidden");
  await json("delete", { path: "." }, 403, "forbidden");
});

test("outside the library: absolute and relative file, raw resource and mutation boundaries", async (t) => {
  const { outside, read, json, http } = await fixture(t);
  for (const path of [outside, `../${basename(outside)}`]) {
    await read(path, 403);
    await json("file", { path, content: "修改" }, 403);
    await json("rename", { path, name: "移动.md" }, 403, "forbidden");
    await json("delete", { path }, 403, "forbidden");
    assert.equal((await http(`files/${encodeURIComponent(posix(path))}`)).statusCode, 403);
  }
  assert.equal(await disk(outside), "库外");
});

test("outside the library: canonical paths through a link stay forbidden", async (t) => {
  const { root, outside, read, json, http } = await fixture(t);
  const path = "链接.md";
  try {
    await symlink(outside, join(root, path), "file");
  } catch (err) {
    if (["EPERM", "ENOTSUP", "EACCES"].includes(err.code)) return t.skip(`symlink: ${err.code}`);
    throw err;
  }
  await read(path, 403);
  assert.equal((await http(media(path))).statusCode, 403);
  await json("file", { path, content: "修改" }, 403);
  await json("delete", { path }, 403, "forbidden");
  assert.equal(await disk(outside), "库外");
});

test("host difference: only a desktop allow_dir permits standalone files; no tree operations", async (t) => {
  const { standalone, read, json, http } = await fixture(t);
  const path = join(standalone, "独立.md");
  const data = await read(path, rust ? 200 : 403);
  if (rust) {
    assert.equal(data.path, "");
    assert.equal(data.abs, posix(path));
    assert.equal(data.content, "独立");
  }
  const res = await http(`files/${encodeURIComponent(posix(path))}`);
  assert.equal(res.statusCode, rust ? 200 : 403);
  if (rust) assert.equal((await buffer(res)).toString(), "独立");
  await json("file", { path, content: "单独保存" }, rust ? 200 : 403);
  await json("rename", { path, name: "移动.md" }, 403, "forbidden");
  await json("delete", { path }, 403, "forbidden");
  for (const op of ["mkdir", "create"]) {
    await json(op, { path: join(standalone, "新建") }, rust ? 403 : 400, rust ? "forbidden" : "invalid_name");
  }
  assert.equal(await disk(path), rust ? "单独保存" : "独立");
});

async function* frames(response) {
  let pending = "";
  for await (const chunk of response.setEncoding("utf8")) {
    pending += chunk;
    const parts = pending.split(/\r?\n\r?\n/);
    pending = parts.pop();
    yield* parts;
  }
}

async function watch(t, http) {
  const res = await http("watch");
  t.after(() => res.destroy());
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /^text\/event-stream/);
  const events = frames(res);
  assert.match((await events.next()).value, /^: *connected$/);
  return events;
}

test("watch: an external write produces an SSE change with a root-relative path", async (t) => {
  const { root, http } = await fixture(t);
  const events = await watch(t, http);
  await writeFile(join(root, note), "外部编辑");
  for await (const frame of events) {
    if (frame.startsWith(":")) continue;
    assert.match(frame, /^event: *change\r?\n/);
    const { paths } = JSON.parse(frame.match(/^data: *(.*)$/m)[1]);
    assert.ok(Array.isArray(paths));
    assert.ok(paths.every(p => typeof p === "string" && !p.includes("\\")));
    if (paths.includes(note)) return;
  }
  assert.fail("SSE disconnected before the change");
});

test("host difference: token-protected root POST vs desktop set_root, closing the old SSE", async (t) => {
  const { http, json, read, next, root, switchRoot } = await fixture(t);
  const events = await watch(t, http);
  await json("root", { root: next }, rust ? 404 : 403);
  assert.equal((await json("info")).root, root);
  const result = await switchRoot();
  if (!rust) assert.deepEqual(result, { root: next, name: basename(next) });
  assert.ok((await events.next()).done);
  assert.equal((await json("info")).root, next);
  assert.deepEqual((await json("tree")).entries.map(e => e.path), ["新.md"]);
  assert.equal((await read("新.md")).content, "新库");
  await read(join(root, note), rust ? 200 : 403);
  await json("delete", { path: join(root, note) }, 403, "forbidden");
});

test("M2 gap: stale draft B must not overwrite external edit C after reading A", async (t) => {
  const { root, read, http } = await fixture(t);
  const path = "记录.txt";
  const file = join(root, path);
  await writeFile(file, "A");
  assert.equal((await read(path)).content, "A");
  const draft = { path, content: "B" };
  await writeFile(file, "C");
  const res = await http("file", { body: JSON.stringify(draft), headers: jsonHeaders });
  const actual = await disk(file);
  if (res.statusCode === 200 && actual === "B") {
    return t.todo("DATA LOSS: HTTP 200, B overwrote C; no save baseline checked");
  }
  assert.equal(actual, "C");
  assert.equal(res.statusCode, 409);
});
