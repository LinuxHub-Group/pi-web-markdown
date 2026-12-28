import assert from "node:assert/strict";
import { access, chmod, constants, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import { fixture, image, note } from "./fixture.mjs";

// Override with a second volume's existing temporary directory on Windows.
// Only fixture-created random subdirectories are ever used for data or removed.
const volume = process.env.PI_MD_TEST_SECOND_VOLUME;
if (volume || process.platform === "linux") test("trash: real cross-volume API round trip and retained backup on failed source cleanup", async t => {
  const parent = volume || "/dev/shm";
  assert.ok(isAbsolute(parent));
  if (!volume) {
    const writable = await access(parent, constants.W_OK).then(() => true, () => false);
    if (!writable || (await stat(parent)).dev === (await stat(tmpdir())).dev) {
      return t.skip("set PI_MD_TEST_SECOND_VOLUME to a writable directory on another volume");
    }
  }
  const { json, read, root, dataDir } = await fixture(t, { recoveryVolume: parent });
  assert.notEqual((await stat(root)).dev, (await stat(dataDir)).dev, "expected different devices");
  const path = "中文 目录";
  const file = join(root, note);
  const bytes = await readFile(join(root, image));
  const original = await readFile(file);
  await mkdir(join(root, path, "empty"));
  await json("delete", { root, path });
  await assert.rejects(stat(join(root, path)), { code: "ENOENT" });
  const { entries: [record] } = await json("recovery");
  assert.equal(record.path, path);
  assert.equal(record.size, original.length + bytes.length);
  await json("restore", { root, id: record.id });
  assert.deepEqual(await readFile(join(root, image)), bytes);
  assert.deepEqual(await readdir(join(root, path, "empty")), []);
  await json("purge", { root, ids: [record.id] });
  assert.deepEqual(await readFile(file), original);

  if (process.platform === "linux" && process.getuid() !== 0) {
    // Read allowed, but the server cannot create a quarantine under this parent.
    await chmod(join(root, path), 0o500);
    try {
      const { recoveryId } = await json("delete", { root, path: note }, 409, "trash_retained");
      const { entries } = await json("recovery");
      assert.deepEqual(entries.map(entry => entry.id), [recoveryId]);
      assert.deepEqual(await readFile(file), original);
    } finally {
      await chmod(join(root, path), 0o700);
    }
  }
  await json("delete", { root, path: note });
  await read(note, 404);
  for (const { id } of (await json("recovery")).entries) {
    const name = `${id}.md`;
    await json("restore", { root, id, name });
    assert.deepEqual(await readFile(join(root, path, name)), original);
  }
});
