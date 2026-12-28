import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, readdir, symlink, unlink, writeFile } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { prepareAssets, assetPayload } from "../../src/lib/attachments.ts";
import { dirname, join } from "node:path";
import test from "node:test";
import { fixture, note, rust } from "./fixture.mjs";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const asset = (name, bytes = png) => ({ name, data: bytes.toString("base64") });
const shot = asset("scope-7bf0a903-a068-4b01-84ff-b280574bc493.png");
const draft = (...assets) => ({
  assets, content: assets.map(({ name }) => `${name.endsWith(".pdf") ? "" : "!"}[图](assets/${name})`).join("\n"),
});
const absent = path => assert.rejects(lstat(path), { code: "ENOENT" });

async function setup(t) {
  const f = await fixture(t);
  const { content, version } = await f.read(note);
  const dir = join(f.root, dirname(note), "assets");
  const save = (payload, status, code) => f.json("file", { root: f.root, path: note, version, ...payload }, status, code);
  return { ...f, dir, save, content, version };
}

test("M3: copy a library, search by chip, reopen its portable screenshot and find subsequent external edits", async t => {
  const { root, next, save, json, http, switchRoot, read } = await setup(t);
  const { assets, text } = prepareAssets([new File([png], "波形.png", { type: "image/png" })]);
  const content = `# 注入测试\n\n${text}\n\nSTM32G431 · 48 V · TIM1_CCR4`;
  await save({ content, ...await assetPayload(content, assets) });
  await cp(root, next, { recursive: true });
  await switchRoot();
  const hits = (await json("search?q=STM32G431")).results;
  assert.ok(hits.some(hit => hit.path === note && hit.line === 5));
  const reopened = await read(note);
  assert.equal(reopened.content, content);
  const relative = reopened.content.match(/!\[.*?\]\((assets\/[^)]+)\)/)[1];
  const file = `${dirname(note)}/${relative}`.replaceAll('\\\\', '/').split('/').map(encodeURIComponent).join('/');
  const response = await http(`files/${file}?type=read`);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(await buffer(response), png);
  await writeFile(join(next, note), content.replace('STM32G431', 'STM32G474'));
  assert.ok((await json('search?q=STM32G474')).results.some(hit => hit.path === note));
  assert.ok(!(await json('search?q=STM32G431')).results.some(hit => hit.path === note));
  assert.equal(await readFile(join(root, note), 'utf8'), content);
});

test("attachments: relative links follow a renamed note, raw bytes survive reopen and link removal", async t => {
  const { root, dir, read, json, save } = await setup(t);
  const { to: path } = await json("rename", { path: note, name: "波形.MD" });
  const payload = draft(shot, asset("a.jpg", Buffer.of(255, 216, 255)), asset("b.jpeg", Buffer.of(255, 216, 255)),
    asset("c.webp", Buffer.from("RIFF0000WEBP")), asset("d_01.gif", Buffer.from("GIF89a")),
    asset("spec.v1.pdf", Buffer.from("%PDF-1.7\n")));
  const { version } = await save({ ...payload, path });
  assert.equal((await read(path)).content, payload.content);
  for (const { name, data } of payload.assets) {
    assert.deepEqual(await readFile(join(dir, name)), Buffer.from(data, "base64"));
    await absent(join(root, "assets", name));
  }
  await json("file", { path, content: "撤销链接", version });
  assert.deepEqual(await readFile(join(dir, shot.name)), png);
});

test("attachments: invalid names, formats, duplicate items, malformed data and removed links never write", async t => {
  const { dir, save, content, read } = await setup(t);
  for (const name of ["../x.png", "..\\x.png", "/x.png", "a:b.png", "NUL.png", ".x.png", "图.png", "a b.png",
    "x.svg", "x.html", "x.jpg", "x.pdf", "x.webp", "x.gif", "png", "x".repeat(252) + ".png"]) {
    await save(draft(shot, asset(name)), 400);
  }
  for (const data of [null, "", "!!!", `data:image/png;base64,${shot.data}`, "iVBORw=="]) {
    await save(draft({ ...shot, data }), 400);
  }
  for (const assets of [null, {}, [null], [{}], [shot, shot], [shot, asset(shot.name.toUpperCase())]]) {
    await save({ ...draft(shot, asset(shot.name.toUpperCase())), assets }, 400);
  }
  for (const text of ["撤销", `![x](assets/${shot.name}.bak)`, `![x](https://example.invalid/assets/${shot.name})`]) {
    await save({ ...draft(shot), content: text }, 400);
  }
  assert.equal((await read(note)).content, content);
  await save({ content: "撤销后保存", assets: [] });
  await absent(dir);
});

test("attachments: decoded size and count limits apply to the whole batch", async t => {
  const { dir, save, read } = await setup(t);
  const batch = Array.from({ length: 33 }, (_, i) => asset(`shot-${i}.png`));
  await save(draft(...batch), 400);
  const bytes = Buffer.alloc(16 * 1024 * 1024 + 1);
  png.copy(bytes);
  await save(draft(asset("large.png", bytes)), 400);
  await save(draft(asset("large.png", bytes.subarray(0, -1)), shot), 400);
  await absent(dir);
  await save(draft(asset("large.png", bytes.subarray(0, -1))));
  await save({ version: (await read(note)).version, ...draft(...batch.slice(0, 32)) });
  assert.equal((await readdir(dir)).length, 33);
});

test("attachments: same-name retries require identical full bytes and never overwrite or clean an existing file", async t => {
  const { dir, save, content, read } = await setup(t);
  await mkdir(dir);
  const existing = join(dir, shot.name);
  const different = Buffer.from(png);
  different[different.length - 1] ^= 1;
  await writeFile(existing, different);
  const payload = draft(asset("new.png"), shot);
  await save(payload, 409);
  assert.equal((await read(note)).content, content);
  assert.deepEqual(await readFile(existing), different);
  await absent(join(dir, "new.png"));
  await writeFile(existing, png);
  await save(payload);
  assert.deepEqual(await readFile(existing), png);
  assert.deepEqual(await readFile(join(dir, "new.png")), png);
});

test("attachments: stale versions cannot publish new files or disturb existing attachments", async t => {
  const { root, dir, save, read } = await setup(t);
  await mkdir(dir);
  await writeFile(join(dir, shot.name), png);
  await writeFile(join(root, note), "外部改动");
  const payload = draft(shot, asset("new.png"));
  await save(payload, 409, "conflict");
  const external = await read(note);
  assert.equal(external.content, "外部改动");
  assert.deepEqual(await readFile(join(dir, shot.name)), png);
  await absent(join(dir, "new.png"));
  await save({ ...payload, version: external.version });
  assert.equal((await read(note)).content, payload.content);
});

test("attachments: archive failure rolls back only new unreferenced files and allows retry", async t => {
  const { root, dataDir, dir, save, content, read } = await setup(t);
  await mkdir(dir);
  await writeFile(join(dir, shot.name), png);
  await writeFile(join(root, "另一篇.md"), `![已有引用](${dirname(note)}/assets/shared.png)`);
  const blocked = join(dataDir, "recovery-v1");
  await writeFile(blocked, "not a directory");
  const payload = draft(shot, asset("shared.png"), asset("new.png"));
  await save(payload, 403, "forbidden");
  assert.equal((await read(note)).content, content);
  assert.deepEqual(await readFile(join(dir, shot.name)), png);
  assert.deepEqual(await readFile(join(dir, "shared.png")), png);
  await absent(join(dir, "new.png"));
  await unlink(blocked);
  await save(payload);
  assert.deepEqual(await readFile(join(dir, "new.png")), png);
});

test("attachments: save-as collision publishes nothing, Markdown copy succeeds without touching the source", async t => {
  const { root, dir, json, read, content } = await setup(t);
  const copy = { root, path: note, ...draft(shot) };
  for (const name of ["副本.txt", "副本.mdx", "副本.markdown", "md"]) {
    await json("save-as", { ...copy, name }, 400, "invalid_name");
  }
  await json("save-as", { ...copy, name: "副本.md", content: `${copy.content}\0` }, 400, "invalid_content");
  await json("save-as", { ...copy, name: "同名.md" }, 409, "exists");
  await absent(dir);
  const { path } = await json("save-as", { ...copy, name: "副本.MD" });
  assert.equal((await read(path)).content, copy.content);
  assert.equal((await read(note)).content, content);
  assert.deepEqual(await readFile(join(dir, shot.name)), png);
});

if (rust) test("desktop single-file launch: the implicit parent is not a library until a folder is picked", async t => {
  const { json, read, root, switchRoot } = await fixture(t, { single: true });
  const { version, editable } = await read(note);
  assert.equal(editable, true);
  const text = await read('记录.txt');
  assert.equal(text.editable, false);
  await json('file', { path: '记录.txt', version: text.version, content: '拒绝' }, 415, 'not_editable');
  await json('tree', undefined, 403);
  await json('search?q=test', undefined, 403);
  await json('file', { root, path: note, version, ...draft(shot) }, 403);
  await json('save-as', { root, path: note, name: 'copy.md', ...draft(shot) }, 403);
  await json('file', { path: note, version, content: '独立文件' });
  await absent(join(root, dirname(note), 'assets'));
  await switchRoot();
  await json('tree');
  await json('search?q=test');
});

test("attachments: reject non-.md, binary, invalid UTF-8 and read-only notes before publishing anything", async t => {
  const { root, readonly, dir, save, read, json } = await setup(t);
  const payload = draft(shot);
  for (const [name, bytes] of [["example.mdx", Buffer.from("# 文本")], ["binary.md", png],
    ["bad.MD", Buffer.of(0xff, 0xfe)], ["null.md", Buffer.from("text\0")]]) {
    const path = join(dirname(note), name);
    await writeFile(join(root, path), bytes);
    const version = createHash("sha256").update(bytes).digest("hex");
    await save({ path, version, ...payload }, 415, "not_editable");
    assert.deepEqual(await readFile(join(root, path)), bytes);
  }
  await save({ ...payload, content: `${payload.content}\0` }, 400, "invalid_content");
  await absent(dir);
  await save({ path: readonly, version: (await read(readonly)).version, ...payload }, 403, "forbidden");
  await absent(join(root, "assets", shot.name));
  assert.deepEqual((await json("recovery")).entries, []);
});

test("attachments: explicit current root required; text and independent file permits do not grant attachment writes", async t => {
  const { root, next, dir, standalone, save, read, switchRoot } = await setup(t);
  await save({ ...draft(shot), root: undefined }, 403);
  await save({ ...draft(shot), root: next }, 409, "root_changed");
  const text = "记录.txt";
  await save({ ...draft(shot), path: text, version: (await read(text)).version }, 415, "not_editable");
  await absent(join(root, "assets", shot.name));
  const path = join(standalone, "独立.md");
  const { version } = await read(path, rust ? 200 : 403);
  await save({ ...draft(shot), path, version }, 403);
  await absent(join(standalone, "assets"));
  assert.equal(await readFile(path, "utf8"), "独立");
  await switchRoot();
  await save({ ...draft(shot), path: join(root, note), root: next }, 403);
  await absent(dir);
});

test("attachments: a blocked assets directory prevents the note write and can be fixed before retry", async t => {
  const { dir, save, read, content } = await setup(t);
  await writeFile(dir, "用户文件");
  await save(draft(shot), 403);
  assert.equal((await read(note)).content, content);
  assert.equal(await readFile(dir, "utf8"), "用户文件");
  await unlink(dir);
  await save(draft(shot));
  assert.deepEqual(await readFile(join(dir, shot.name)), png);
});

test("attachments: reject linked assets directories, even if the destination is inside the library", async t => {
  const { root, standalone, dir, save, read, content } = await setup(t);
  for (const dest of [standalone, join(root, "assets")]) {
    await symlink(dest, dir, process.platform === "win32" ? "junction" : "dir");
    await save(draft(shot), 403);
    await absent(join(dest, shot.name));
    await unlink(dir);
  }
  assert.equal((await read(note)).content, content);
});

test("attachments: a file symlink is not an identical retry, even with matching bytes", async t => {
  const { standalone, dir, save, read, content } = await setup(t);
  const dest = join(standalone, shot.name);
  await mkdir(dir);
  await writeFile(dest, png);
  try {
    await symlink(dest, join(dir, shot.name), "file");
  } catch (err) {
    if (["EPERM", "ENOTSUP", "EACCES"].includes(err.code)) return t.skip(`symlink: ${err.code}`);
    throw err;
  }
  await save(draft(asset("new.png"), shot), 403);
  await absent(join(dir, "new.png"));
  assert.equal((await read(note)).content, content);
  assert.deepEqual(await readFile(dest), png);
});
