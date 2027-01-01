import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import { creationShortcut, documentMode, editableNote, LARGE_NOTE_THRESHOLD, needsVirtualEditor, noteName, textDirection } from '../src/lib/notes.ts';
import { canSaveTab, documentString, editTab, observeFile, recoveredTab, rememberBaseline, savedTab, snapshot } from '../src/lib/documents.ts';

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

test('long-note direction keeps Chinese Markdown left-to-right without overriding RTL headings', () => {
  for (const title of ['电机控制实验报告', '寄存器和测量值', '測定結果', '모터 제어', 'Отчёт', '中文 שלום']) {
    assert.equal(textDirection(`# ${title}\n\n[跳至末尾](#end)`), 'ltr', title);
  }
  for (const title of ['שלום', 'العربية', 'ﷲ', 'שלום 中文']) {
    assert.equal(textDirection(`\uFEFF## 2026. ${title}`), 'rtl', title);
  }
  assert.equal(textDirection('\uFEFF# 电机'), 'ltr');
  assert.equal(textDirection(' '.repeat(4096) + 'שלום'), 'ltr');
});

test('256 Ki switches the renderer, not edit permissions; large recovered drafts never use textarea', () => {
  const atLimit = 'x'.repeat(LARGE_NOTE_THRESHOLD);
  assert.equal(needsVirtualEditor(note, atLimit), false);
  assert.equal(needsVirtualEditor(note, atLimit + '字'), true);
  for (const content of [atLimit + 'x', 'x'.repeat(3 * 1024 * 1024)]) {
    const big = { ...note, content };
    assert.equal(needsVirtualEditor(big, 'shrunk'), true);
    assert.equal(editableNote(big), true);
    for (const mode of ['preview', 'source', 'split']) assert.equal(documentMode(big, mode), mode);
    assert.equal(documentMode({ ...big, editable: false }, 'source'), 'preview');
    assert.equal(editableNote({ ...big, version: undefined }), false);
  }
});

test('same-length replacements compare the mounted tree; preview and backup share one string', t => {
  const content = '寄存器\n'.repeat(80000);
  const current = tab({ ...note, content });
  const state = EditorState.create({ doc: content });
  rememberBaseline(current.file, state.doc);
  const from = content.length - 2;
  const change = state.update({ changes: { from, to: from + 1, insert: '值' } }).state;
  const flatten = t.mock.method(change.doc, 'toString');
  const edited = editTab(current, change.doc);
  assert.equal(edited.draft, change.doc);
  assert.equal(flatten.mock.callCount(), 0);
  assert.equal(documentString(change.doc), snapshot(edited).content);
  assert.equal(flatten.mock.callCount(), 1);
  const restored = change.update({ changes: { from, to: from + 1, insert: '器' } }).state;
  assert.equal(editTab(edited, restored.doc).draft, null);
});

test('virtual edits preserve snapshots, recovery, conflicts and changes during save', t => {
  const content = '电机\n'.repeat(100000);
  const current = tab({ ...note, content });
  const state = EditorState.create({ doc: content });
  const change = state.update({ changes: { from: content.length, insert: 'FOC' } }).state;
  const flatten = t.mock.method(change.doc, 'toString', assert.fail);
  const edited = editTab(current, change.doc);
  assert.equal(edited.draft, change.doc);
  assert.equal(canSaveTab(edited), true);
  flatten.mock.restore();
  const record = snapshot(edited);
  assert.equal(record.content, content + 'FOC');
  assert.equal(recoveredTab(current, record).draft, record.content);
  assert.equal(editTab(edited, state.doc).draft, null);
  const remote = { ...note, version: 'another', content: 'external' };
  const conflict = observeFile(edited, remote);
  assert.equal(conflict.conflict.disk, remote);
  assert.equal(snapshot(conflict).content, record.content);
  assert.equal(canSaveTab(conflict), false);
  assert.equal(observeFile(edited, { ...remote, content: record.content }).draft, null);
  const saving = { ...edited, saving: true };
  const result = { version: 'saved' };
  assert.equal(savedTab(saving, record.content, result).draft, null);
  const next = savedTab(editTab(saving, state.doc), record.content, result);
  assert.equal(next.file.content, record.content);
  assert.equal(next.draft, state.doc);
  assert.equal(snapshot(next).version, result.version);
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
