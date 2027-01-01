import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat, symlink, truncate, unlink, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { buffer, json as parseJSON } from "node:stream/consumers";
import test from "node:test";
import { fixture, image, note, posix, rust } from "./fixture.mjs";

const media = (path) => `files/${path.split("/").map(encodeURIComponent).join("/")}?type=read`;
const disk = (path) => readFile(path, "utf8");
const versionOf = (bytes) => createHash("sha256").update(bytes).digest("hex");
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
  assert.equal(data.editable, true);
  assert.equal(data.language, "markdown");
  assert.equal(data.content, "![示例](./图%20片.svg)\n");
  assert.equal(data.size, Buffer.byteLength(data.content));
  assert.ok(Number.isFinite(data.mtime) && data.mtime > 0);
  assert.equal((await read("同名.md")).content, "另一篇\n");
  const readme = await disk(join(root, "README.md"));
  assert.equal((await read("README.md")).content, readme.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n"));
  await read(folder.path, 400);
  await read("missing.md", 404);
});

const directoryUrl = (root, path = "") => `directory?${new URLSearchParams({ root, path })}`;
const namesUrl = (root, q = "", first = false) => `names?${new URLSearchParams({ root, q, first })}`;
const treeFile = path => ({ type: "file", path, name: basename(path) });
const treeDir = (path, children) => ({ type: "dir", path, name: basename(path), ...(children && { children }) });

test("directory: one level only, root-relative paths, files before folders and natural ordering", async t => {
  const { root, json } = await fixture(t);
  const parent = "中文 目录/层 #1";
  await mkdir(join(root, parent));
  for (const dir of ["a10", "A2"]) await mkdir(join(root, parent, dir));
  for (const path of ["Z10.md", "z2.txt", "a10/child.md"]) await writeFile(join(root, parent, path), "");
  const top = await json(directoryUrl(posix(root)));
  assert.equal(top.root, root);
  assert.ok(top.entries.every(e => !e.path.includes("/") && !("children" in e) && !("size" in e)));
  assert.deepEqual(top.entries.find(e => e.path === "中文 目录"), treeDir("中文 目录"));
  assert.ok(!top.entries.some(e => e.name.startsWith(".")));
  assert.deepEqual(await json(directoryUrl(root, parent)), { root, entries: [
    treeFile(`${parent}/z2.txt`), treeFile(`${parent}/Z10.md`), treeDir(`${parent}/A2`), treeDir(`${parent}/a10`),
  ] });
  assert.deepEqual(await json(directoryUrl(root, `${parent}/A2`)), { root, entries: [] });
  await json(directoryUrl(root, note), undefined, 400, "invalid_path");
  await json(directoryUrl(root, "missing"), undefined, 404, "not_found");
});

test("names: scan unopened folders; match filenames, relative paths and whole subtrees", async t => {
  const { root, json } = await fixture(t);
  const folder = "中文 目录", dir = `${folder}/Shelf`, nested = `${dir}/未展开`;
  const path = `${nested}/Probe.PDF`;
  await mkdir(join(root, nested), { recursive: true });
  await mkdir(join(root, dir, "empty"));
  await writeFile(join(root, path), "");
  await writeFile(join(root, dir, "other.txt"), "");
  const branch = children => treeDir(folder, [treeDir(dir, children)]);
  const leaf = treeDir(nested, [treeFile(path)]);
  const search = q => json(namesUrl(posix(root), q));
  assert.deepEqual(await search("  pRoBe.p  "), { root, entries: [branch([leaf])] });
  assert.deepEqual(await search("ELf/未"), { root, entries: [branch([leaf])] });
  const subtree = [treeFile(`${dir}/other.txt`), treeDir(`${dir}/empty`, []), leaf];
  assert.deepEqual(await search("sHELF"), { root, entries: [branch(subtree)] });
  assert.deepEqual((await search("")).entries.find(e => e.path === folder).children.find(e => e.path === dir),
    treeDir(dir, subtree));
  assert.deepEqual((await search("同名.md")).entries, [treeFile("同名.md"), treeDir(folder, [treeFile(note)])]);
  await unlink(join(root, path));
  assert.deepEqual(await search("probe.pdf"), { root, entries: [] });
});

test("names first: flat startup choice in the first folder with files, not the entire tree", async t => {
  const { next, root, switchRoot, json } = await fixture(t);
  const first = async (root, path) => assert.deepEqual(await json(namesUrl(root, "", true)),
    { root, entries: path ? [treeFile(path)] : [] });
  await first(root, "README.md");
  await switchRoot();
  await unlink(join(next, "新.md"));
  for (const path of ["part1", "Part2/子目录", "part10", "node_modules"]) {
    await mkdir(join(next, path), { recursive: true });
  }
  await writeFile(join(next, "part1/.hidden.md"), "");
  await writeFile(join(next, "node_modules/README.md"), "");
  await first(next);
  for (const path of ["part10/README.md", "Part2/子目录/info.txt", "Part2/子目录/a10.md", "Part2/子目录/A2.mdx",
    "Part2/子目录/Readme.MD", "Part2/other.txt", "root.txt"]) {
    await writeFile(join(next, path), "");
    await first(next, path);
  }
});

test("directory and names: hidden and ignored branches cannot be listed or reached by path", async t => {
  const { root, standalone, json } = await fixture(t);
  const parent = "中文 目录";
  for (const dir of [".cache", "node_modules", "System Volume Information"]) {
    await mkdir(join(root, parent, dir, "child"), { recursive: true });
    await writeFile(join(root, parent, dir, "child/forbidden.md"), "");
    await json(directoryUrl(root, `${parent}/${dir}/child`), undefined, 403, "forbidden");
  }
  await writeFile(join(root, parent, ".forbidden.md"), "");
  assert.deepEqual((await json(directoryUrl(root, parent))).entries.map(e => e.path), [note, image]);
  assert.deepEqual((await json(namesUrl(root, "forbidden"))).entries, []);
  for (const path of [".", "..", "../独立", "assets/..", "assets//x", "/assets", "\\assets", "assets\\child",
    "C:/windows", "C:child", "//host/share", "node_modules", ".hidden", root, standalone, join(root, parent)]) {
    await json(directoryUrl(root, path), undefined, 403, "forbidden");
  }
});

test("directory and names: reject links and junctions, including aliases of allowed folders", async t => {
  const { root, standalone, json } = await fixture(t);
  for (const [alias, target] of [["alias-inside", join(root, "中文 目录")], ["alias-outside", standalone]]) {
    await mkdir(join(target, "child"));
    try {
      await symlink(target, join(root, alias), process.platform === "win32" ? "junction" : "dir");
    } catch (err) {
      if (["EPERM", "ENOTSUP", "EACCES"].includes(err.code)) return t.skip(`directory link: ${err.code}`);
      throw err;
    }
    for (const path of [alias, `${alias}/child`]) await json(directoryUrl(root, path), undefined, 403, "forbidden");
  }
  assert.ok(!(await json(directoryUrl(root))).entries.some(e => e.path.startsWith("alias-")));
  assert.deepEqual((await json(namesUrl(root, "alias-"))).entries, []);
  assert.deepEqual((await json(namesUrl(root, "独立"))).entries, []);
});

test("directory and names: explicit current root required even for desktop grants and stale requests", async t => {
  const { json, root, standalone, next, switchRoot } = await fixture(t);
  for (const url of ["directory?path=", "names?q=x", directoryUrl("."), namesUrl("")]) {
    await json(url, undefined, 400, "invalid_path");
  }
  const reject = async root => {
    for (const url of [directoryUrl(root), namesUrl(root, "新"), namesUrl(root, "", true)]) {
      await json(url, undefined, 409, "root_changed");
    }
  };
  await reject(standalone);
  await reject(next);
  await switchRoot();
  await reject(root);
  for (const url of [directoryUrl(next), namesUrl(next, "新")]) {
    assert.deepEqual(await json(url), { root: next, entries: [treeFile("新.md")] });
  }
});

if (rust) test("directory and names: a desktop single-file parent grants no library listing", async t => {
  const { root, json } = await fixture(t, { single: true });
  for (const url of [directoryUrl(root), namesUrl(root, "同名"), namesUrl(root, "", true)]) {
    await json(url, undefined, 403, "forbidden");
  }
});

// Keep this fixture below host path limits; Windows long paths are opt-in.
if (process.platform !== "win32") test("names: explicit depth failure, shallow browsing and startup still work", async t => {
  const { root, json } = await fixture(t);
  const deep = Array(128).fill("d").join("/");
  await mkdir(join(root, deep), { recursive: true });
  await writeFile(join(root, deep, "bottom.md"), "");
  let { entries } = await json(namesUrl(root, "bottom.md"));
  for (let i = 0; i < 128; i++) entries = entries[0].children;
  assert.deepEqual(entries, [treeFile(`${deep}/bottom.md`)]);
  await mkdir(join(root, deep, "deeper"));
  await json(namesUrl(root, "bottom.md"), undefined, 413, "too_deep");
  assert.ok((await json(directoryUrl(root))).entries.some(e => e.path === "d"));
  assert.deepEqual((await json(namesUrl(root, "", true))).entries, [treeFile("README.md")]);
});

test("directory and names: a flat folder beyond 20,000 files remains complete and searchable", async t => {
  const { root, json } = await fixture(t);
  const dir = "flat", count = 20_001;
  await mkdir(join(root, dir));
  await Promise.all(Array.from({ length: 32 }, async (_, start) => {
    for (let i = start; i < count; i += 32) await writeFile(join(root, dir, `note${i}.md`), "");
  }));
  const tail = treeFile(`${dir}/note20000.md`);
  const direct = (await json(directoryUrl(root, dir))).entries;
  assert.equal(direct.length, count);
  assert.deepEqual(direct.at(-1), tail);
  assert.deepEqual((await json(namesUrl(root, dir))).entries, [treeDir(dir, direct)]);
  assert.deepEqual((await json(namesUrl(root, "NOTE20000"))).entries, [treeDir(dir, [tail])]);
});

test("files: relative SVG, encoded segments, byte ranges and missing asset", async (t) => {
  const { root, read, http } = await fixture(t);
  const meta = await read(image);
  assert.equal(meta.kind, "image");
  assert.equal(meta.editable, false);
  assert.equal(meta.readOnlyReason, "extension");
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

test("file: manual JSON saves persist .md regardless of case, reject invalid writes", async (t) => {
  const { root, read, json } = await fixture(t);
  await json("create", { path: "记录.MD" });
  for (const path of [note, "记录.MD"]) {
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
    assert.equal(data.kind, "markdown");
    assert.equal(data.editable, true);
    assert.equal(data.content, content);
  }
  await json("file", { path: note }, 400);
  await json("file", { path: "missing.md", content: "" }, 404);
  await json("file", { path: image, content: "" }, 415);
  await json("file", { path: note, content: "" }, 415, undefined, { "content-type": "text/plain" });
  assert.equal(await disk(join(root, note)), `# 保存 ${note}\n`);
});

test("file: the editor gets LF; hashes, sizes and history use the exact UTF-8 disk bytes", async (t) => {
  const { root, read, json } = await fixture(t);
  const path = "原稿.MD";
  const file = join(root, path);
  for (const bom of ["", "\uFEFF"]) {
    for (const eol of ["\n", "\r\n"]) {
      const raw = `${bom}# 文本${eol}${eol}有\uFEFF字${eol}`;
      await writeFile(file, raw);
      const data = await read(path);
      assert.equal(data.editable, true);
      assert.ok(!("readOnlyReason" in data));
      assert.equal(data.content, "# 文本\n\n有\uFEFF字\n");
      assert.equal(data.version, versionOf(raw));
      assert.equal(data.size, Buffer.byteLength(raw));
      const content = `${data.content}\t粘贴  \n不补末尾换行`;
      const expected = bom + content.replaceAll("\n", eol);
      const saved = await json("file", { path, content, version: data.version });
      assert.equal(saved.size, Buffer.byteLength(expected));
      assert.equal(saved.version, versionOf(expected));
      assert.equal(await disk(file), expected);
      assert.equal((await read(path)).content, content);
      // Older drafts can contain the original BOM and Windows line breaks.
      const legacy = bom + content.replaceAll("\n", "\r\n");
      const again = await json("file", { path, content: legacy, version: saved.version });
      assert.equal(again.version, saved.version);
      assert.equal(await disk(file), expected);
    }
  }
  const original = "\uFEFF# 文本\r\n\r\n有\uFEFF字\r\n";
  const entry = (await json("recovery")).entries.find(item => item.size === Buffer.byteLength(original));
  const { path: copy } = await json("restore", { root, id: entry.id, name: "历史.md" });
  assert.equal(await disk(join(root, copy)), original);
});

test("file: a BOM-only baseline defaults to LF, and a second U+FEFF is body text", async (t) => {
  const { root, read, json } = await fixture(t);
  const file = join(root, note);
  await writeFile(file, "\uFEFF");
  const empty = await read(note);
  assert.equal(empty.content, "");
  assert.equal(empty.size, 3);
  await json("file", { path: note, version: empty.version, content: "\uFEFF粘贴\r\n第二行" });
  assert.equal(await disk(file), "\uFEFF粘贴\n第二行");
  const raw = "\uFEFF\uFEFF正文\r\n";
  await writeFile(file, raw);
  const { content, version } = await read(note);
  assert.equal(content, "\uFEFF正文\n");
  for (const draft of [content, raw]) {
    await json("file", { path: note, version, content: draft });
    assert.equal(await disk(file), raw);
  }
});

test("file: format-only external changes conflict; mixed or lone CR notes remain read-only", async (t) => {
  const { root, read, json } = await fixture(t);
  const file = join(root, note);
  await writeFile(file, "a\nb\n");
  let previous = await read(note);
  for (const raw of ["a\r\nb\r\n", "\uFEFFa\r\nb\r\n"]) {
    await writeFile(file, raw);
    const current = await read(note);
    assert.equal(current.content, previous.content);
    await json("file", { path: note, content: "新", version: previous.version }, 409, "conflict");
    assert.equal(await disk(file), raw);
    previous = current;
  }
  for (const raw of ["a\r\nb\n", "a\nb\r\n", "a\rb", "a\r\nb\r", "a\r\r\n"]) {
    await writeFile(file, raw);
    const data = await read(note);
    assert.equal(data.kind, "markdown");
    assert.equal(data.content, raw);
    assert.equal(data.editable, false);
    assert.equal(data.readOnlyReason, "lineEndings");
    assert.equal(data.version, versionOf(raw));
    await json("file", { path: note, content: "新", version: previous.version }, 409, "conflict");
    await json("file", { path: note, content: "新", version: data.version }, 415, "not_editable");
    assert.equal(await disk(file), raw);
  }
  assert.deepEqual((await json("recovery")).entries, []);
});

test("file: a new copy preserves legacy text; invalid draft line endings never create an uneditable note", async (t) => {
  const { root, read, json } = await fixture(t);
  const path = "记录.txt";
  const name = "副本.md";
  const content = "\uFEFF原文\r\n续文";
  await writeFile(join(root, path), content);
  assert.equal((await read(path)).content, content);
  await json("save-as", { path, name, content });
  assert.equal(await disk(join(root, name)), content);
  assert.equal((await read(name)).content, "原文\n续文");
  const { version } = await read(note);
  for (const invalid of ["a\rb", "a\r\nb\n"]) {
    await json("file", { path: note, version, content: invalid }, 400, "invalid_content");
    await json("save-as", { path, name: "错误.md", content: invalid }, 400, "invalid_content");
  }
  await read("错误.md", 404);
  assert.deepEqual((await json("recovery")).entries, []);
});

test("file: enforce 4 MiB including restored CRLF and BOM before publishing attachments", async (t) => {
  const { root, read, json } = await fixture(t);
  const file = join(root, note);
  const raw = "\uFEFF\r\n";
  await writeFile(file, raw);
  const { version } = await read(note);
  const assets = [{ name: "shot.gif", data: Buffer.from("GIF89a").toString("base64") }];
  const payload = { root, path: note, version, assets };
  const limit = 4 * 1024 * 1024;
  const content = "![](assets/shot.gif)\n".padEnd(limit - 4, "x");
  await json("file", { ...payload, content: `${content}x` }, 413);
  assert.equal(await disk(file), raw);
  await assert.rejects(stat(join(dirname(file), "assets")), { code: "ENOENT" });
  assert.deepEqual((await json("recovery")).entries, []);
  const saved = await json("file", { ...payload, content });
  assert.equal(saved.size, limit);
  assert.equal(saved.version, versionOf(`\uFEFF${content.replace("\n", "\r\n")}`));
  assert.equal((await stat(file)).size, limit);
  assert.equal((await read(note)).content, content);
  assert.equal(await disk(join(dirname(file), "assets/shot.gif")), "GIF89a");
});

test("file: .txt, code and alternate Markdown formats stay readable but cannot be saved", async (t) => {
  const { root, read, json } = await fixture(t);
  const markdown = ["另存.MARKDOWN", "笔记.mdown", "文稿.MkD", "组件.mdx"];
  const content = "# 只读格式测试";
  for (const path of [...markdown, "记录.txt", "脚本.js", "README", "md", ".md", "备忘.md.txt"]) {
    await writeFile(join(root, path), content);
    const data = await read(path);
    assert.equal(data.editable, false, path);
    assert.equal(data.readOnlyReason, "extension", path);
    if (markdown.includes(path)) assert.equal(data.kind, "markdown");
    if (path === "记录.txt") assert.equal(data.kind, "text");
    assert.equal(data.content, content);
    assert.match(data.version, /^[a-f0-9]{64}$/);
    await json("file", { path, content: "拒绝", version: data.version, editable: true }, 415, "not_editable");
    assert.equal(await disk(join(root, path)), content);
  }
  const hits = (await json(searchUrl("只读格式测试"))).results.map(hit => hit.path);
  for (const path of markdown) assert.ok(hits.includes(path), path);
  assert.deepEqual((await json("recovery")).entries, []);
});

test("file: canonical targets determine editability, not the name of a link", async (t) => {
  const { root, read, json } = await fixture(t);
  try {
    await symlink(join(root, "记录.txt"), join(root, "alias.md"), "file");
    await symlink(join(root, note), join(root, "alias.txt"), "file");
  } catch (err) {
    if (["EPERM", "ENOTSUP", "EACCES"].includes(err.code)) return t.skip(`symlink: ${err.code}`);
    throw err;
  }
  assert.ok(!(await json(directoryUrl(root))).entries.some(e => e.name.startsWith("alias.")));
  assert.deepEqual((await json(namesUrl(root, "alias."))).entries, []);
  const text = await read("alias.md");
  assert.equal(text.path, "记录.txt");
  assert.equal(text.editable, false);
  await json("file", { path: "alias.md", version: text.version, content: "拒绝" }, 415, "not_editable");
  await json("rename", { path: "alias.md", name: "绕过.md" }, 400, "invalid_name");
  assert.equal(await disk(join(root, "记录.txt")), "原文");
  const markdown = await read("alias.txt");
  assert.equal(markdown.path, note);
  assert.equal(markdown.editable, true);
  await json("file", { path: "alias.txt", version: markdown.version, content: "新正文" });
  assert.equal(await disk(join(root, note)), "新正文");
});

test("file: binary and oversized reads omit content; oversized save leaves the original intact", async (t) => {
  const { root, read, json } = await fixture(t);
  const tooBig = 4 * 1024 * 1024 + 1;
  await writeFile(join(root, "binary.bin"), Buffer.of(0));
  const previous = await read("cheatsheet.md");
  await truncate(join(root, "cheatsheet.md"), tooBig);
  await json("file", { path: previous.path, content: "覆盖", version: previous.version }, 409, "conflict");
  assert.equal((await stat(join(root, previous.path))).size, tooBig);
  for (const [path, kind] of [["clip.mp3", "audio"], ["clip.mp4", "video"], ["book.pdf", "pdf"],
    ["binary.bin", "binary"], ["cheatsheet.md", "toolarge"]]) {
    if (["audio", "video", "pdf"].includes(kind)) await writeFile(join(root, path), "");
    const data = await read(path);
    assert.equal(data.kind, kind);
    assert.equal(data.editable, false);
    assert.equal(data.readOnlyReason, ({ binary: "binary", toolarge: "size" })[kind] ?? "extension");
    assert.ok(!("content" in data));
  }
  const { version, content } = await read(note);
  await json("file", { path: note, version, content: "a".repeat(tooBig) }, 413);
  assert.equal(await disk(join(root, note)), content);
});

test("file: matching raw versions do not authorize binary or malformed UTF-8 disguised as .md", async (t) => {
  const { root, read, json } = await fixture(t);
  for (const [bytes, reason] of [
    [Buffer.of(0), "binary"], [Buffer.of(1, 2, 3), "binary"], [Buffer.from("x".repeat(9000) + "\0"), "binary"],
    [Buffer.concat([Buffer.from("# 笔记"), Buffer.of(0xc3)]), "encoding"],
    [Buffer.of(0xff, 0xfe, 97, 0), "encoding"], [Buffer.of(0xfe, 0xff, 0, 97), "encoding"],
  ]) {
    await writeFile(join(root, note), bytes);
    const data = await read(note);
    assert.equal(data.kind, "binary");
    assert.equal(data.editable, false);
    assert.ok(!("content" in data));
    assert.equal(data.readOnlyReason, reason);
    const version = versionOf(bytes);
    await json("file", { path: note, content: "替换", version }, 415, "not_editable");
    assert.deepEqual(await readFile(join(root, note)), bytes);
  }
  const path = "同名.md";
  const { content, version } = await read(path);
  const binary = "x".repeat(9000) + "\0";
  await json("file", { path, version, content: binary }, 400, "invalid_content");
  await json("save-as", { path, name: "binary.md", content: binary }, 400, "invalid_content");
  assert.equal(await disk(join(root, path)), content);
  await read("binary.md", 404);
  assert.deepEqual((await json("recovery")).entries, []);
});

test("file: read-only copy remains readable after denied save", async (t) => {
  const { readonly, read, json } = await fixture(t);
  const path = basename(readonly);
  const { content, version, editable, readOnlyReason } = await read(path);
  assert.equal(readOnlyReason, "access");
  assert.equal(content, "只读");
  assert.equal(editable, false);
  await json("file", { path, content: "修改", version }, 403, "forbidden");
  assert.equal(await disk(readonly), "只读");
});

test("create/save-as require explicit .md; rename preserves the file permission boundary, not directory suffixes", async (t) => {
  const { root, read, json } = await fixture(t);
  const copy = { root, path: "同名.md", content: "新副本" };
  for (const name of ["md", "无后缀", "草稿.txt", "副本.md.js", "副本.markdown", "副本.mdx"]) {
    await json("create", { path: name }, 400, "invalid_name");
    await json("save-as", { ...copy, name }, 400, "invalid_name");
    await json("rename", { path: copy.path, name }, 400, "invalid_name");
    await read(name, 404);
  }
  assert.equal((await read(copy.path)).content, "另一篇\n");
  await json("save-as", { ...copy, name: "副本.MD" });
  await json("rename", { path: "副本.MD", name: "副本.mD" });
  assert.equal((await read("副本.mD")).content, copy.content);
  await json("rename", { path: "记录.txt", name: "越界.MD" }, 400, "invalid_name");
  await json("rename", { path: "记录.txt", name: "记录.markdown" });
  await json("rename", { path: "记录.markdown", name: "越界.md" }, 400, "invalid_name");
  const text = await read("记录.markdown");
  assert.equal(text.content, "原文");
  assert.equal(text.editable, false);
  await json("mkdir", { path: "目录.txt" });
  await json("rename", { path: "目录.txt", name: "目录.md" });
  await json("rename", { path: "目录.md", name: "目录" });
  assert.ok((await stat(join(root, "目录"))).isDirectory());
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
  for (const path of ["", "..", "../越界.md", ".hidden.md", " bad.md", "bad.", "a?b.md", "NUL.md", "com1.MD"]) {
    await json("create", { path }, 400, "invalid_name");
  }
  await json("rename", { path: note, name: "a/b" }, 400, "invalid_name");
  await json("create", { path: "missing/file.md" }, 404, "not_found");
  await json("create", { path: `${note}/child.md` }, 400, "invalid_parent");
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
  assert.ok(!(await json(directoryUrl(root))).entries.some(e => e.path === path));
  assert.deepEqual((await json(namesUrl(root, path))).entries, []);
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
    assert.equal(data.editable, true);
  }
  const text = join(standalone, "独立.txt");
  await writeFile(text, "只读授权");
  const other = await read(text, rust ? 200 : 403);
  if (rust) {
    assert.equal(other.editable, false);
    assert.equal(other.content, "只读授权");
  }
  await json("file", { path: text, version: other.version, content: "禁止" }, rust ? 415 : 403);
  assert.equal(await disk(text), "只读授权");
  const res = await http(`files/${encodeURIComponent(posix(path))}`);
  assert.equal(res.statusCode, rust ? 200 : 403);
  if (rust) assert.equal((await buffer(res)).toString(), "独立");
  await json("file", { path, version: data.version, content: "单独保存" }, rust ? 200 : 403);
  await json("save-as", { path, name: "副本.md", content: "禁止" }, 403);
  await json("rename", { path, name: "移动.md" }, 403, "forbidden");
  await json("delete", { path }, 403, "forbidden");
  for (const op of ["mkdir", "create"]) {
    await json(op, { path: join(standalone, "新建.md") }, 403, "forbidden");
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
    const { paths, structure } = JSON.parse(frame.match(/^data: *(.*)$/m)[1]);
    assert.equal(typeof structure, 'boolean');
    if (process.platform === 'linux') assert.equal(structure, false);
    assert.ok(Array.isArray(paths));
    assert.ok(paths.every(p => typeof p === "string" && !p.includes("\\")));
    if (paths.includes(note)) return;
  }
  assert.fail("SSE disconnected before the change");
});

test("watch: creating a file invalidates its parent directory", async t => {
  const { root, http } = await fixture(t);
  const events = await watch(t, http);
  const path = '中文 目录/new.md';
  await writeFile(join(root, path), 'new');
  for await (const frame of events) {
    if (frame.startsWith(':')) continue;
    const event = JSON.parse(frame.match(/^data: *(.*)$/m)[1]);
    if (event.paths.includes(path) && event.structure) return;
  }
  assert.fail('No structural change received');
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
  const path = "记录.md";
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
  await json("restore", { root, id: history.id, name: "写成代码.c" }, 400, "invalid_input");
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
  await json("restore", { id: trash.id, name: "写成笔记.md" }, 400, "invalid_input");
  await json("restore", { id: trash.id });
  const restored = await read("记录.txt");
  assert.equal(restored.content, "原文");
  assert.equal(restored.editable, false);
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
