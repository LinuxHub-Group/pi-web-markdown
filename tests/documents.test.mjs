import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { discardDraft, listDrafts, storeDraft } from '../src/lib/drafts.ts';
import { editTab, observeFile, recoveredTab, savedTab, snapshot, tabIsDirty } from '../src/lib/documents.ts';

const note = (content = 'A') => ({
  path: '笔记.md', abs: '/notes/笔记.md', dir: '/notes', name: '笔记.md',
  size: 1, mtime: 1, language: 'markdown', kind: 'markdown', content, version: `revision-${content}`,
});
const opened = () => ({ id: crypto.randomUUID(), root: '/notes', key: note().abs, abs: note().abs,
  file: note(), draft: null, loading: false, error: null });
const saved = { version: 'revision-B', mtime: 2, size: 1 };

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
