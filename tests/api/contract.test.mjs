import assert from "node:assert/strict";
import { access, constants, readFile, readdir, stat, symlink, truncate, unlink, utimes, writeFile } from "node:fs/promises";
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
    const { version } = await read(path);
    assert.match(version, /^[a-f0-9]{64}$/);
    const saved = await json("file", { path, content, version });
    assert.notEqual(saved.version, version);
    assert.equal((await read(path)).version, saved.version);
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
  await json("file", { path, content: "修改", version: (await read(path)).version }, 500);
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
  await json("file", { path, content: "正文", version: (await read(path)).version });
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
  await json("create", { path: `${note}/child` }, 400, "invalid_parent");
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
  await json("file", { path, version: data.version, content: "单独保存" }, rust ? 200 : 403);
  await json("save-as", { path, name: "副本.md", content: "禁止" }, 403);
  await json("rename", { path, name: "移动.md" }, 403, "forbidden");
  await json("delete", { path }, 403, "forbidden");
  for (const op of ["mkdir", "create"]) {
    await json(op, { path: join(standalone, "新建") }, 403, "forbidden");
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

test("stale drafts: same size and mtime, missing version, deletion and no SSE", async (t) => {
  const { root, read, json } = await fixture(t);
  const path = "记录.txt";
  const file = join(root, path);
  const time = new Date(1700000000000);
  await writeFile(file, "A");
  await utimes(file, time, time);
  const { version, mtime } = await read(path);
  await writeFile(file, "C");
  await utimes(file, time, time);
  assert.equal((await read(path)).mtime, mtime);
  await json("file", { path, content: "B" }, 428, "version_required");
  await json("file", { path, content: "B", version }, 409, "conflict");
  assert.equal(await disk(file), "C");
  await unlink(file);
  await json("file", { path, content: "B", version }, 409, "conflict");
  await assert.rejects(stat(file), { code: "ENOENT" });
  const copy = { root, path, name: "副本.md", content: "B" };
  await json("save-as", { ...copy, name: "../x.md" }, 400);
  assert.equal((await json("save-as", copy)).path, copy.name);
  await json("save-as", { ...copy, content: "X" }, 409, "exists");
  assert.equal((await read(copy.name)).content, "B");
});

test("two simultaneous saves: only one may replace the baseline", async (t) => {
  const { read, http, json } = await fixture(t);
  const { version } = await read(note);
  const responses = await Promise.all(["甲", "乙"].map(content => http("file", {
    headers: jsonHeaders, body: JSON.stringify({ path: note, content, version }),
  })));
  const results = await Promise.all(responses.map(r => parseJSON(r)));
  const status = responses.map(r => r.statusCode);
  assert.deepEqual([...status].sort(), [200, 409]);
  assert.equal((await read(note)).version, results[status.indexOf(200)].version);
  assert.equal((await json("recovery")).entries.length, 1);
});

test("recover history and deleted directory copies without overwriting; isolate roots", async (t) => {
  const { root, next, read, json, switchRoot } = await fixture(t);
  const { content, version } = await read(note);
  await json("file", { path: note, content: "edited", version });
  const { entries: [history] } = await json("recovery");
  assert.equal(history.path, note);
  assert.equal(history.kind, "history");
  assert.equal(history.size, Buffer.byteLength(content));
  await json("restore", { root, id: history.id }, 409, "exists");
  await json("restore", { root, id: history.id, name: "../unsafe" }, 400);
  await json("restore", { root, id: "../other" }, 403);
  const result = await json("restore", { root, id: history.id, name: "原始.md" });
  assert.equal((await read(result.path)).content, content);
  assert.equal((await read(note)).content, "edited");
  await json("delete", { root, path: dirname(note) });
  const trash = (await json("recovery")).entries.find(record => record.kind === "trash");
  assert.ok(trash.isDir);
  await json("mkdir", { path: dirname(note) });
  await json("restore", { root, id: trash.id }, 409);
  await json("restore", { root, id: trash.id, name: "另一个位置" });
  assert.equal((await read("另一个位置/同名.md")).content, "edited");
  assert.equal((await read("另一个位置/图 片.svg")).kind, "image");
  await switchRoot();
  assert.deepEqual((await json("recovery")).entries, []);
  await json("restore", { root, id: trash.id }, 409, "root_changed");
  await json("restore", { root: next, id: trash.id }, 404);
  await json("delete", { root, path: "新.md" }, 409, "root_changed");
  assert.equal((await read("新.md")).content, "新库");
});

test("history expiry never removes trash and oversized deletion keeps the original", async (t) => {
  const { root, dataDir, read, json } = await fixture(t);
  const save = async content => json("file", { path: note, content, version: (await read(note)).version });
  await save("one");
  await json("delete", { path: "记录.txt" });
  const records = (await json("recovery")).entries;
  const store = join(dataDir, "recovery-v1");
  const [scope] = await readdir(store);
  for (const entry of records) {
    await writeFile(join(store, scope, entry.id, "entry.json"), JSON.stringify({ ...entry, time: 0 }));
  }
  await save("two");
  const current = (await json("recovery")).entries;
  assert.equal(current.length, 2);
  const trash = current.find(item => item.kind === "trash");
  assert.equal(trash.time, 0);
  assert.ok(current.find(item => item.kind === "history").time > 0);
  await json("restore", { id: trash.id });
  assert.equal((await read("记录.txt")).content, "原文");
  // Sparse file in the fixture only. The quota check must precede any move.
  if (process.platform !== "win32") {
    await truncate(join(root, "记录.txt"), 1024 ** 3 + 1);
    await json("delete", { path: "记录.txt" }, 500);
    assert.equal((await stat(join(root, "记录.txt"))).size, 1024 ** 3 + 1);
  }
});

test("storage failure blocks both replacement and deletion", async (t) => {
  const { root, dataDir, read, json } = await fixture(t);
  const { content, version } = await read(note);
  await writeFile(join(dataDir, "recovery-v1"), "not a directory");
  await json("file", { path: note, content: "replacement", version }, 500);
  await json("delete", { path: note }, 500);
  assert.equal(await disk(join(root, note)), content);
});

const searchUrl = (q, root) => `search?${new URLSearchParams(root ? { q, root } : { q })}`;

test("search: unopened Markdown, literal terms, Unicode snippets and fresh disk contents", async (t) => {
  const { root, json } = await fixture(t);
  const dir = "中文 目录/未展开";
  const path = `${dir}/同名.MARKDOWN`;
  await json("mkdir", { path: dir });
  const register = "TIM1_CCR4 = TIM1_CCR4 + 1;";
  await writeFile(join(root, path), `# 测试\r\n\r\nSTM32G431 采样波形\r\n${register}\r[CH1]+.*\n${"🧪".repeat(500)}波形细节${"试".repeat(500)}`);
  await writeFile(join(root, note), "STM32G474");
  await writeFile(join(root, "记录.txt"), register);
  await writeFile(join(root, "TIM1_CCR4.md"), "only in the filename");
  const search = q => json(searchUrl(q, posix(root)));
  const data = await search("采样波");
  assert.equal(data.root, root);
  assert.equal(data.truncated, false);
  assert.deepEqual(data.results, [{ path, line: 3, snippet: "STM32G431 采样波形" }]);
  assert.deepEqual((await search("STM32G431")).results, data.results);
  assert.deepEqual((await search("STM32G474")).results, [{ path: note, line: 1, snippet: "STM32G474" }]);
  assert.deepEqual((await search("TIM1_CCR4")).results, [{ path, line: 4, snippet: register }]);
  assert.deepEqual((await search("tim1_ccr4")).results, []);
  assert.deepEqual((await search("[CH1]+.*")).results, [{ path, line: 5, snippet: "[CH1]+.*" }]);
  const [hit] = (await search("波形细节")).results;
  assert.equal(hit.line, 6);
  assert.match(hit.snippet, /^…🧪+波形细节试+…$/u);
  assert.ok(hit.snippet.length < 150);
  await writeFile(join(root, path), "外部改动后\nTIM2_CCR3");
  assert.deepEqual((await search("TIM1_CCR4")).results, []);
  assert.deepEqual((await search("TIM2_CCR3")).results, [{ path, line: 2, snippet: "TIM2_CCR3" }]);
});

test("search: skip hidden and ignored directories, oversized, binary and invalid UTF-8 notes", async (t) => {
  const { root, json } = await fixture(t);
  const { mkdir } = await import("node:fs/promises");
  const q = "不应列出的词";
  const initial = await json(searchUrl(q));
  for (const dir of [".cache", "node_modules"]) {
    await mkdir(join(root, dir));
    await writeFile(join(root, dir, "inside.md"), q);
  }
  await writeFile(join(root, ".private.md"), q);
  await writeFile(join(root, "binary.mdx"), `${q}\0`);
  await writeFile(join(root, "invalid.mkd"), Buffer.concat([Buffer.from(q), Buffer.of(0xff)]));
  await writeFile(join(root, "large.mdown"), q);
  await truncate(join(root, "large.mdown"), 4 * 1024 * 1024 + 1);
  const result = await json(searchUrl(q));
  assert.deepEqual(result.results, []);
  assert.equal(result.skipped, initial.skipped + 6);
  assert.equal(result.truncated, false);
});

test("search: file links are not followed, even inside the current library", async (t) => {
  const { root, outside, json } = await fixture(t);
  await writeFile(join(root, note), "链接目标");
  await writeFile(outside, "链接目标");
  try {
    await symlink(join(root, note), join(root, "inside.md"), "file");
    await symlink(outside, join(root, "outside.md"), "file");
  } catch (err) {
    if (["EPERM", "ENOTSUP", "EACCES"].includes(err.code)) return t.skip(`symlink: ${err.code}`);
    throw err;
  }
  const result = await json(searchUrl("链接目标"));
  assert.deepEqual(result.results, [{ path: note, line: 1, snippet: "链接目标" }]);
  assert.ok(result.skipped >= 2);
});

test("search: no traversal via a directory link or Windows junction to a permitted desktop folder", async (t) => {
  const { root, standalone, json } = await fixture(t);
  try {
    await symlink(standalone, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  } catch (err) {
    if (["EPERM", "ENOTSUP", "EACCES"].includes(err.code)) return t.skip(`directory link: ${err.code}`);
    throw err;
  }
  const result = await json(searchUrl("独立"));
  assert.deepEqual(result.results, []);
  assert.ok(result.skipped >= 1);
});

test("search: restrict scans to the active library, not standalone grants or old roots", async (t) => {
  const { root, standalone, next, json, switchRoot } = await fixture(t);
  await json(searchUrl("独立", standalone), undefined, 409, "root_changed");
  assert.deepEqual((await json(searchUrl("独立"))).results, []);
  assert.deepEqual((await json(searchUrl("新库"))).results, []);
  await switchRoot();
  await json(searchUrl("另一篇", root), undefined, 409, "root_changed");
  assert.deepEqual((await json(searchUrl("另一篇"))).results, []);
  const result = await json(searchUrl("新库", next));
  assert.equal(result.root, next);
  assert.deepEqual(result.results, [{ path: "新.md", line: 1, snippet: "新库" }]);
});

test("search: validate queries and report truncation only when another matching line exists", async (t) => {
  const { root, json } = await fixture(t);
  for (const q of ["", "   ", "a\nb", "a\0b", "字".repeat(257)]) {
    await json(searchUrl(q), undefined, 400, "invalid_query");
  }
  const q = "批量命中";
  await writeFile(join(root, note), `${q}\n`.repeat(200));
  const complete = await json(searchUrl(q));
  assert.equal(complete.results.length, 200);
  assert.equal(complete.results.at(-1).line, 200);
  assert.equal(complete.truncated, false);
  await writeFile(join(root, note), `${q}\n`.repeat(201));
  const limited = await json(searchUrl(q));
  assert.deepEqual(limited.results, complete.results);
  assert.equal(limited.truncated, true);
});
