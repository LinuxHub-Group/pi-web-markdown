import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { Text } from '@codemirror/state';
import { createDraftQueue } from '../src/lib/draft-queue.ts';
import { discardDraft, listDrafts, storeDraft } from '../src/lib/drafts.ts';
import { prepareAssets, assetPayload } from '../src/lib/attachments.ts';
import { editTab, observeFile, recoveredTab, savedTab, snapshot, tabIsDirty } from '../src/lib/documents.ts';

const note = (content = 'A') => ({
  path: '笔记.md', abs: '/notes/笔记.md', dir: '/notes', name: '笔记.md',
  size: 1, mtime: 1, language: 'markdown', kind: 'markdown', editable: true, content, version: `revision-${content}`,
});
const opened = () => ({ id: crypto.randomUUID(), root: '/notes', key: note().abs, abs: note().abs,
  file: note(), draft: null, loading: false, error: null });
const saved = { version: 'revision-B', mtime: 2, size: 1 };

const large = 'x'.repeat(256 * 1024 + 1);
function draftQueue(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failed = t.mock.fn();
  t.after(() => assert.equal(failed.mock.callCount(), 0));
  return createDraftQueue(failed);
}

test('draft backup defers large Text and string serialization until 500 ms idle', async t => {
  const queue = draftQueue(t);
  const first = { ...opened(), draft: Text.of(['not yet serialized', large]) };
  const stringify = t.mock.method(first.draft, 'toString');
  queue.update(first);
  t.mock.timers.tick(400);
  const next = { ...first, draft: large };
  queue.update(next, first);
  t.mock.timers.tick(499);
  assert.equal(stringify.mock.callCount(), 0);
  assert.deepEqual(await listDrafts(first.root), []);
  t.mock.timers.tick(1);
  const [record] = await listDrafts(first.root);
  assert.equal(record.content, large);
  await discardDraft(first.id);
});

test('continuous edits back up the latest draft within two seconds per open instance', async t => {
  const queue = draftQueue(t);
  let current = opened();
  for (let i = 0; i < 5; i++) {
    if (i) t.mock.timers.tick(400);
    const next = { ...current, draft: large + i };
    queue.update(next, current);
    current = next;
  }
  const other = { ...opened(), draft: large };
  queue.update(other);
  t.mock.timers.tick(399);
  assert.deepEqual(await listDrafts(current.root), []);
  t.mock.timers.tick(1);
  const records = await listDrafts(current.root);
  assert.equal(records.length, 1);
  assert.equal(records[0].content, current.draft);
  t.mock.timers.tick(100);
  assert.equal((await listDrafts(current.root)).length, 2);
  await Promise.all([discardDraft(current.id), discardDraft(other.id)]);
});

test('small drafts persist immediately; save, undo and close cancel pending backups and remove old records', async t => {
  const queue = draftQueue(t);
  const small = { ...opened(), draft: Text.of([large.slice(1)]) };
  const pending = { ...small, draft: large };
  queue.update(pending);
  queue.update(small, pending);
  assert.equal((await listDrafts(small.root))[0].content, large.slice(1));
  t.mock.timers.tick(2000);
  assert.equal((await listDrafts(small.root))[0].content, large.slice(1));
  queue.update(pending, small);
  queue.update(savedTab(pending, large, saved), pending);
  const undo = { ...opened(), draft: large };
  queue.update(undo);
  queue.update(editTab(undo, undo.file.content), undo);
  const closed = { ...opened(), draft: large };
  queue.update(closed);
  queue.discard(closed.id);
  queue.flush();
  t.mock.timers.tick(2500);
  assert.deepEqual(await listDrafts(small.root), []);
});

test('flush drains all pending backups once with the latest rename and post-save baseline', async t => {
  const queue = draftQueue(t);
  const original = { ...opened(), draft: large };
  const renamed = { ...original, abs: '/notes/renamed.md' };
  const updated = savedTab(renamed, 'B', saved);
  const other = { ...opened(), draft: Text.of(['second', large]) };
  const stringify = t.mock.method(other.draft, 'toString');
  queue.update(original);
  queue.update(renamed, original);
  queue.update(updated, renamed);
  queue.update(other);
  assert.equal(stringify.mock.callCount(), 0);
  queue.flush();
  const records = await listDrafts(original.root);
  assert.equal(records.length, 2);
  assert.equal(records.find(item => item.key === other.id).content, 'second\n' + large);
  const record = records.find(item => item.key === original.id);
  assert.equal(record.abs, renamed.abs);
  assert.equal(record.version, saved.version);
  assert.equal(record.content, original.draft);
  await Promise.all([discardDraft(original.id), discardDraft(other.id)]);
  queue.flush();
  t.mock.timers.tick(2500);
  assert.equal(stringify.mock.callCount(), 1);
  assert.deepEqual(await listDrafts(original.root), []);
});

test('screenshots stay with a renamed draft, survive recovery and follow undo / redo without writing stale links', async () => {
  const first = prepareAssets([new File(['image'], 'scope.png', { type: 'image/png' })]);
  const tab = { ...editTab(opened(), first.text), assets: first.assets, abs: '/notes/重命名.md' };
  const undone = editTab(tab, 'A');
  assert.equal(snapshot(undone), null);
  assert.deepEqual(await assetPayload('A', undone.assets), {});
  assert.equal(snapshot(editTab(tab, '其他内容')).assets, undefined);
  assert.deepEqual(await assetPayload(first.text.replace('assets/', 'https://example.org/assets/'), first.assets), {});
  assert.deepEqual(await assetPayload(first.text.replace('.png)', '.png.bak)'), first.assets), {});
  const redo = editTab(undone, first.text);
  await storeDraft(snapshot(redo));
  const reopened = await import('../src/lib/drafts.ts?reopen-assets');
  const draft = (await reopened.listDrafts(tab.root)).find(d => d.key === tab.id);
  assert.equal(draft.abs, tab.abs);
  const recovered = recoveredTab({ ...opened(), abs: tab.abs }, draft);
  assert.equal(await recovered.assets[0].blob.text(), 'image');
  assert.equal(recovered.draft, first.text);
  const conflict = observeFile(recovered, note('外部更新'));
  assert.equal(conflict.assets, recovered.assets);
  assert.ok(conflict.conflict);
  await discardDraft(draft.key);
  assert.ok(!(await listDrafts(tab.root)).some(item => item.key === tab.id));
});

test('the saved snapshot acknowledges only its own assets and preserves later screenshots', async () => {
  const file = new File([new Uint8Array(70001).fill(0xaa)], 'a.png', { type: 'image/png' });
  const a = prepareAssets([file]);
  const b = prepareAssets([file], a.assets);
  assert.notEqual(a.assets[0].name, b.assets[1].name);
  const payload = await assetPayload(a.text, b.assets);
  assert.equal(payload.assets.length, 1);
  assert.equal(payload.assets[0].data, Buffer.alloc(70001, 0xaa).toString('base64'));
  const current = { ...opened(), draft: a.text + b.text, saving: true, assets: b.assets };
  const savedA = savedTab(current, a.text, saved);
  assert.equal(savedA.draft, current.draft);
  assert.deepEqual(savedA.assets, [b.assets[1]]);
  assert.equal(snapshot(savedA).version, saved.version);
  assert.deepEqual(savedTab(savedA, current.draft, saved).assets, []);
});

test('invalid attachments and excess pending bytes or files fail before changing text', () => {
  const one = new File(['a'], 'a.png', { type: 'image/png' });
  assert.throws(() => prepareAssets([new File(['a'], 'a.svg', { type: 'image/svg+xml' })]), TypeError);
  assert.throws(() => prepareAssets(Array(33).fill(one)), RangeError);
  assert.throws(() => prepareAssets([one], [{ name: 'old.png', blob: { size: 16 * 1024 ** 2 } }]), RangeError);
});

test('A → local B → external C: never rebase B on C, even after repeated refreshes', () => {
  const tab = editTab(opened(), 'B');
  const conflict = observeFile(observeFile(tab, note('C')), note('C'));
  assert.equal(conflict.file.version, note().version);
  assert.equal(conflict.conflict.disk.content, 'C');
  assert.equal(conflict.draft, 'B');
  assert.ok(tabIsDirty(conflict));
  assert.equal(observeFile(conflict, note()).conflict, undefined);
  assert.equal(observeFile(conflict, null).conflict.disk, null);
  assert.equal(observeFile(conflict, null).draft, 'B');
  assert.equal(observeFile(opened(), note('C')).file.content, 'C');
  assert.equal(observeFile(tab, note('B')).draft, null);
});

test('only the in-flight snapshot is acknowledged; typing and undo while saving survive', () => {
  const saving = { ...editTab(opened(), 'B'), saving: true };
  assert.equal(observeFile(saving, note('C')), saving);
  assert.equal(savedTab(saving, 'B', saved).draft, null);
  for (const text of ['A', 'C', '']) {
    const next = savedTab(editTab(saving, text), 'B', saved);
    assert.equal(next.draft, text);
    assert.equal(snapshot(next).version, saved.version);
    assert.equal(next.file.content, 'B');
    assert.equal(next.saving, false);
    assert.equal(tabIsDirty(editTab(next, 'B')), false);
  }
});

test('recovery is explicit and protects a newer edit, old baseline and missing original', () => {
  const record = snapshot(editTab(opened(), '恢复'));
  const other = editTab(opened(), '新内容');
  assert.equal(recoveredTab(other, record), other);
  assert.equal(recoveredTab(opened(), record).conflict, undefined);
  assert.equal(recoveredTab({ ...opened(), root: '/other' }, record).draft, null);
  const changed = recoveredTab(observeFile(opened(), note('C')), record);
  assert.equal(changed.draft, record.content);
  assert.equal(changed.conflict.disk.content, 'C');
  assert.equal(snapshot(changed).version, record.version);
  const gone = recoveredTab(observeFile(opened(), null), record);
  assert.equal(gone.draft, record.content);
  assert.equal(gone.conflict.disk, null);
  assert.equal(gone.file.abs, record.abs);
});

test('IndexedDB: crash recovery after module reload, same names, distinct sessions, rename, discard and expiration', async () => {
  const original = snapshot(editTab(opened(), '初稿'));
  const second = snapshot(editTab(opened(), '另一窗口'));
  const other = { ...original, root: '/else', abs: '/else/笔记.md', key: 'another-root' };
  await Promise.all([storeDraft(original), storeDraft(second), storeDraft(other)]);
  const reopened = await import('../src/lib/drafts.ts?restart');
  assert.deepEqual((await reopened.listDrafts(original.root)).map(d => d.content).sort(), ['初稿', '另一窗口'].sort());
  assert.deepEqual(await listDrafts(other.root), [other]);
  const renamed = { ...original, abs: '/notes/新名字.md', content: '改名后' };
  await Promise.all([storeDraft(renamed), discardDraft(second.key)]);
  assert.deepEqual(await listDrafts(original.root), [renamed]);
  await storeDraft({ ...renamed, time: Date.now() - 31 * 86400000 });
  assert.deepEqual(await listDrafts(original.root), []);
  await Promise.all([storeDraft(other), discardDraft(other.key)]);
  assert.deepEqual(await listDrafts(other.root), []);
});
