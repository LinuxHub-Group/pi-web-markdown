import assert from "node:assert/strict";
import { chmod, link, lstat, mkdir, readFile, readdir, rename, symlink, truncate, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fixture, note, rust } from "./fixture.mjs";

const absent = path => assert.rejects(lstat(path), { code: "ENOENT" });
const disk = path => readFile(path, "utf8");

async function setup(t) {
  const f = await fixture(t);
  const list = async () => (await f.json("recovery")).entries;
  const trash = async path => {
    await f.json("delete", { root: f.root, path });
    return (await list()).find(entry => entry.kind === "trash" && entry.path === path);
  };
  const purge = (ids, status, code) => f.json("purge", { root: f.root, ids }, status, code);
  const { trashLimitEntries, trashLimitBytes } = await f.json("recovery");
  assert.equal(trashLimitEntries, 1024);
  assert.equal(trashLimitBytes, 1024 ** 3);
  const store = join(f.dataDir, "recovery-v1");
  const [scope] = await readdir(store);
  return { ...f, db: join(store, scope), list, trash, purge, trashLimitEntries, trashLimitBytes };
}

test("purge: single and snapshot batches leave history, restored copies and later deletions alone", async t => {
  const { root, db, json, read, list, trash, purge } = await setup(t);
  const { content, version } = await read(note);
  await json("file", { root, path: note, version, content: "edited" });
  const [history] = await list();
  const first = await trash("同名.md");
  const file = await trash("记录.txt");
  assert.equal(file.size, Buffer.byteLength("原文"));
  await json("restore", { root, id: file.id });
  await mkdir(join(root, dirname(note), "empty"));
  const folder = await trash(dirname(note));
  assert.ok(folder.isDir && folder.size > 0);
  assert.deepEqual(await purge([first.id]), { ok: true, removed: 1 });
  await absent(join(db, first.id));
  await json("restore", { root, id: first.id }, 404);

  const snapshot = (await list()).filter(e => e.kind === "trash").map(e => e.id);
  assert.deepEqual(new Set(snapshot), new Set([file.id, folder.id]));
  await writeFile(join(root, "同名.md"), "later deletion");
  const later = await trash("同名.md");
  assert.deepEqual(await purge(snapshot), { ok: true, removed: 2 });
  assert.deepEqual((await readdir(db)).sort(), [history.id, later.id].sort());
  assert.equal(await disk(join(root, "记录.txt")), "原文");
  await json("restore", { root, id: later.id });
  await json("restore", { root, id: history.id });
  assert.equal((await read("同名.md")).content, "later deletion");
  assert.equal((await read(note)).content, content);
});

test("purge: reject unscoped, malformed, oversized, duplicate, history and missing selections before deleting", async t => {
  const { root, json, read, list, trash, purge, trashLimitEntries } = await setup(t);
  await json("file", { root, path: note, version: (await read(note)).version, content: "edit" });
  const [history] = await list();
  const { id } = await trash("同名.md");
  const original = await list();
  await json("purge", { ids: [id] }, 400, "invalid_path");
  await json("purge", { root, all: true }, 400, "invalid_input");
  await json("purge", { root, ids: [id] }, 415, "bad_content_type", { "content-type": "text/plain" });
  const over = Array.from({ length: trashLimitEntries + 1 }, (_, i) => `t${i.toString(16).padStart(64, "0")}`);
  for (const ids of [null, id, [], [id, 1], [id, id], over]) await purge(ids, 400, "invalid_input");
  for (const invalid of [history.id, "", "../other", `../${id}`, `${id}/data`, `t${"A".repeat(64)}`, "*"]) {
    await purge([id, invalid], 403, "forbidden");
  }
  await purge([id, `t${"0".repeat(64)}`], 404, "not_found");
  assert.deepEqual(await list(), original);
});

test("purge: the old root and standalone grants cannot be used after switching libraries", async t => {
  const { root, next, standalone, db, json, trash, switchRoot } = await setup(t);
  const { id } = await trash("记录.txt");
  await switchRoot();
  await json("delete", { root: next, path: "新.md" });
  const { entries: [current] } = await json("recovery");
  for (const other of [root, standalone]) {
    await json("purge", { root: other, ids: [id] }, 409, "root_changed");
  }
  await json("purge", { root: next, ids: [current.id, id] }, 404, "not_found");
  assert.deepEqual((await json("recovery")).entries, [current]);
  await json("purge", { root: next, ids: [current.id] });
  assert.deepEqual((await json("recovery")).entries, []);
  assert.equal(await disk(join(db, id, "data")), "原文");
});

if (rust) test("purge: the desktop single-file parent is not a library", async t => {
  const { root, json } = await fixture(t, { single: true });
  await json("purge", { root, ids: [`t${"0".repeat(64)}`] }, 403);
});

test("purge: validate metadata and payload sizes and never remove unrelated wrapper files", async t => {
  const { db, outside, trash, purge } = await setup(t);
  const first = await trash("记录.txt");
  const folder = await trash(dirname(note));
  const dir = join(db, folder.id);
  const info = join(dir, "entry.json");
  const ids = [first.id, folder.id];
  for (const invalid of [{ kind: "history" }, { id: first.id }, { path: "../库外.md" }, { isDir: false }, { size: folder.size + 1 }]) {
    await writeFile(info, JSON.stringify({ ...folder, ...invalid }));
    await purge(ids, 403);
  }
  await writeFile(info, JSON.stringify(folder));
  await writeFile(join(dir, "unrelated"), "keep");
  await purge(ids, 403);
  assert.equal(await disk(join(dir, "unrelated")), "keep");
  await unlink(join(dir, "unrelated"));
  await writeFile(join(dir, "data", "new"), "new");
  await purge(ids, 403);
  assert.equal(await disk(join(dir, "data", "new")), "new");
  assert.equal(await disk(join(db, first.id, "data")), "原文");
  assert.equal(await disk(outside), "库外");
});

test("purge: reject symlinks or junctions in the store, wrapper, payload and nested directories", async t => {
  const { db, standalone, trash, purge } = await setup(t);
  const { id } = await trash(dirname(note));
  const dir = join(db, id);
  const data = join(dir, "data");
  const type = process.platform === "win32" ? "junction" : "dir";
  for (const path of [db, dir, data]) {
    const real = `${path}-original`;
    await rename(path, real);
    await symlink(real, path, type);
    await purge([id], 403);
    await unlink(path);
    await rename(real, path);
  }
  const pending = join(db, `.purging-${id}`);
  await symlink(standalone, pending, type);
  await purge([id], 403);
  await unlink(pending);
  await symlink(standalone, join(data, "nested"), type);
  await purge([id], 403);
  assert.equal(await disk(join(standalone, "独立.md")), "独立");
  assert.match(await disk(join(data, "同名.md")), /示例/);
});

if (process.platform !== "win32") test("purge: linked metadata or payloads cannot redirect a batch", async t => {
  const { db, standalone, trash, purge } = await setup(t);
  const first = await trash("同名.md");
  const { id } = await trash("记录.txt");
  for (const name of ["entry.json", "data"]) {
    const from = join(db, id, name);
    const alias = join(standalone, name);
    await link(from, alias);
    await purge([first.id, id], 403);
    await unlink(alias);
    await rename(from, alias);
    await symlink(alias, from);
    await purge([first.id, id], 403);
    await unlink(from);
    await rename(alias, from);
  }
  assert.equal(await disk(join(db, first.id, "data")), "另一篇\n");
  assert.equal(await disk(join(db, id, "data")), "原文");
});

if (process.platform !== "win32") test("purge: a full trash refuses new deletions until space is explicitly freed", async t => {
  const { root, json, trash, purge, trashLimitBytes } = await setup(t);
  await truncate(join(root, "记录.txt"), trashLimitBytes); // sparse fixture only
  const full = await trash("记录.txt");
  assert.equal(full.size, trashLimitBytes);
  await json("delete", { root, path: "同名.md" }, 500, "storage_full");
  assert.equal(await disk(join(root, "同名.md")), "另一篇\n");
  await purge([full.id]);
  assert.ok(await trash("同名.md"));
});

if (process.platform !== "win32" && process.getuid() !== 0) test("purge: an interrupted batch isolates the partial record and never resumes it on a later request", async t => {
  const { root, db, json, list, trash, purge } = await setup(t);
  const first = await trash("记录.txt");
  const { id } = await trash(dirname(note));
  const last = await trash("同名.md");
  const staged = join(db, `.purging-${id}`);
  const original = join(db, id, "data");
  await chmod(original, 0o500); // readable for validation but children cannot be unlinked
  try {
    await purge([first.id, id, last.id], 403);
    await absent(join(db, first.id));
    assert.deepEqual(await list(), [last]);
    await json("restore", { root, id }, 404);
    await purge([id], 404);
    await purge([last.id]);
    assert.deepEqual(await list(), []);
    assert.equal(JSON.parse(await disk(join(staged, "entry.json"))).id, id);
    assert.match(await disk(join(staged, "data", "同名.md")), /示例/);
  } finally {
    await chmod(join(staged, "data"), 0o700).catch(() => chmod(original, 0o700));
  }
});
