import assert from 'node:assert/strict';
import test from 'node:test';
import { creationShortcut, documentMode, editableNote, NOTE_EDIT_LIMIT, noteName, readOnlyMessage } from '../src/lib/notes.ts';
import { editTab, observeFile, recoveredTab, snapshot } from '../src/lib/documents.ts';

const note = { abs: '/notes/test.md', content: '', kind: 'markdown', editable: true, version: 'initial' };
const tab = file => ({ id: 'tab', key: file.abs, abs: file.abs, file, root: '/notes', draft: null });

test('new notes append .md exactly once without losing dots inside the title', () => {
  for (const [input, expected] of [[' 电流采样 ', '电流采样.md'], ['电流采样.md', '电流采样.md'],
    ['参数.Md', '参数.md'], ['硬件设计 V1.2', '硬件设计 V1.2.md'], ['FOC.c', 'FOC.c.md']]) {
    assert.equal(noteName(input), expected);
  }
  for (const input of ['', ' ', '.md', '.MD', '..', '../x', 'a/b', 'a\\b', '.hidden', 'a|b']) {
    assert.equal(noteName(input), '');
  }
});

test('new-note shortcuts distinguish folders and ignore composition and AltGr', () => {
  const event = { key: 'n', ctrlKey: true };
  assert.equal(creationShortcut(event), 'create-file');
  assert.equal(creationShortcut({ ...event, key: 'N', shiftKey: true }), 'create-dir');
  assert.equal(creationShortcut({ key: 'N', metaKey: true }), 'create-file');
  for (const patch of [{ key: 'p' }, { altKey: true }, { ctrlKey: false }, { isComposing: true }, { keyCode: 229 }]) {
    assert.equal(creationShortcut({ ...event, ...patch }), null);
  }
});

test('only authorized .md payloads allow editing, regardless of the last note mode', () => {
  assert.equal(editableNote({ ...note, abs: 'D:/demo/NOTE.MD' }), true);
  assert.equal(documentMode(note, 'split'), 'split');
  for (const patch of [{ editable: false }, { editable: undefined }, { version: undefined }, { content: undefined },
    { kind: 'binary' }, { abs: '/notes/.md' }, { abs: '/notes/sample.mdx' }, { abs: '/notes/file.md.txt' },
    { abs: '/notes/code.c', kind: 'text' }, { abs: '/notes/raw.txt', kind: 'text' }]) {
    const file = { ...note, ...patch };
    assert.equal(editableNote(file), false);
    assert.equal(documentMode(file, 'split'), file.kind === 'text' ? 'source' : 'preview');
    const current = tab(file);
    assert.equal(editTab(current, 'unwanted'), current);
    assert.equal(snapshot(current), null);
  }
});

test('notes above the editor limit stay writable to the server but open as read-only previews', () => {
  const atLimit = { ...note, content: 'x'.repeat(NOTE_EDIT_LIMIT) };
  assert.equal(editableNote(atLimit), true);
  assert.equal(documentMode(atLimit, 'split'), 'split');
  for (const content of ['x'.repeat(NOTE_EDIT_LIMIT + 1), 'x'.repeat(3 * 1024 * 1024)]) {
    const big = { ...note, content };
    assert.equal(editableNote(big), false);
    for (const preferred of ['preview', 'source', 'split']) assert.equal(documentMode(big, preferred), 'preview');
    assert.equal(readOnlyMessage(big), 'md.readOnlyEditor');
    const current = tab(big);
    assert.equal(editTab(current, 'unwanted'), current);
    assert.equal(snapshot(current), null);
  }
});

test('non-md drafts from older releases remain exportable after refresh without granting write access', () => {
  const file = { ...note, abs: '/notes/old.txt', kind: 'text', editable: false };
  const draft = { key: 'legacy', abs: file.abs, root: '/notes', content: '保留', version: file.version };
  const recovered = observeFile(recoveredTab(tab(file), draft), file);
  assert.equal(recovered.conflict.disk, file);
  assert.equal(editTab(recovered, 'overwrite'), recovered);
  assert.equal(snapshot(recovered).content, draft.content);
  assert.equal(editableNote(recovered.file), false);
  const missing = recoveredTab({ ...tab(file), file: null }, draft);
  assert.equal(missing.conflict.disk, null);
  assert.equal(editableNote(missing.file), false);
});

test('permission changes with unchanged bytes keep a draft and only re-enable writing on a matching baseline', () => {
  const editing = editTab(tab(note), 'new text');
  const blocked = observeFile(editing, { ...note, editable: false });
  assert.ok(blocked.conflict);
  assert.equal(editableNote(blocked.file), false);
  assert.equal(blocked.draft, 'new text');
  assert.ok(observeFile(blocked, { ...note, version: 'external' }).conflict);
  const resumed = observeFile(blocked, note);
  assert.equal(resumed.conflict, undefined);
  assert.equal(editableNote(resumed.file), true);
  assert.equal(resumed.draft, 'new text');
});
