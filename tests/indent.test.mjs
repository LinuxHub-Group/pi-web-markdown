import assert from 'node:assert/strict';
import test from 'node:test';
import { history, redo, undo } from '@codemirror/commands';
import { EditorState, StateEffect, Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { largeInput } from '../src/lib/large-input.ts';
import { detectIndentUnit, indentEdit, indentShortcut } from '../src/lib/indent.ts';

test('infer indentation from nonblank lines; ignore alignment, cap deep runs and default to two spaces', () => {
  assert.equal(detectIndentUnit('# title\n\n\t  \n * comment'), '  ');
  assert.equal(detectIndentUnit('    first\r\n        second\r\n * comment'), '    ');
  assert.equal(detectIndentUnit('    first\n\tsecond\n\t\tthird'), '\t');
  assert.equal(detectIndentUnit('\tfirst\n   second\n\t\t'), '   ');
  assert.equal(detectIndentUnit(' '.repeat(100) + 'deep'), ' '.repeat(8));
});

test('only plain Tab and Shift+Tab indent; Escape releases both until focus resets the flag', () => {
  const tab = { key: 'Tab' };
  const escape = { key: 'Escape' };
  assert.equal(indentShortcut(tab, false, false), 'indent');
  assert.equal(indentShortcut({ ...tab, shiftKey: true }, false, false), 'outdent');
  assert.equal(indentShortcut(escape, false, false), 'release');
  for (const shiftKey of [false, true]) assert.equal(indentShortcut({ ...tab, shiftKey }, false, true), null);
  for (const event of [tab, escape]) {
    assert.equal(indentShortcut(event, true, false), null);
    for (const patch of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { defaultPrevented: true }]) {
      assert.equal(indentShortcut({ ...event, ...patch }, false, false), null);
    }
  }
  for (const key of ['s', 'v', 'z', 'Enter']) assert.equal(indentShortcut({ key, ctrlKey: true }, false, false), null);
});

function result(value, from, to, unit = '  ', outdent = false) {
  const edit = indentEdit(value, from, to, unit, outdent);
  return edit && [value.slice(0, edit.start) + edit.text + value.slice(edit.end), edit.from, edit.to];
}

test('Tab inserts at the caret or replaces a single-line selection using UTF-16 offsets', () => {
  assert.deepEqual(result('', 0, 0), ['  ', 2, 2]);
  assert.deepEqual(result('💡旧值乙', 2, 4, '\t'), ['💡\t乙', 3, 3]);
  assert.deepEqual(result('\n尾', 0, 0), ['  \n尾', 2, 2]);
});

test('indent and outdent a partial block once, leaving empty and unselected lines alone', () => {
  const text = 'ab\n\ncd\nnext';
  const indented = result(text, 1, 7);
  assert.deepEqual(indented, ['  ab\n\n  cd\nnext', 3, 11]);
  assert.deepEqual(result(...indented, '  ', true), [text, 1, 7]);
  assert.deepEqual(result('\na\nb', 0, 3, '\t'), ['\n\ta\nb', 0, 4]);
  assert.equal(result('\n\n', 0, 2), null);
});

test('Shift+Tab clamps endpoints inside removed prefixes, including the last partial line', () => {
  assert.deepEqual(result('    ab', 1, 1, '    ', true), ['ab', 0, 0]);
  assert.deepEqual(result('  ab\n    cd', 1, 6, '    ', true), ['ab\ncd', 0, 3]);
  assert.deepEqual(result('\tA\n B\n     C', 0, 12, '\t', true), ['A\nB\n C', 0, 6]);
  assert.deepEqual(result('\n\txyz', 3, 4, '  ', true), ['\nxyz', 2, 3]);
  assert.equal(result('no indent', 3, 3, '  ', true), null);
});

// Capture DOM callbacks without a browser; use real CM transactions and history.
function editor(t, doc, anchor, head = anchor) {
  const changes = [], errors = [];
  const props = { documentId: 'note', allowAssets: true, onAssetError: key => errors.push(key) };
  const host = Object.assign(new EventTarget(), { dataset: { dropId: props.documentId } });
  let handlers, mount;
  t.mock.method(EditorView, 'domEventHandlers', events => { handlers = events; return []; });
  t.mock.method(ViewPlugin, 'define', create => { mount = create; return []; });
  const input = largeInput(() => props, (doc, assets) => {
    if (assets) props.assets = assets;
    changes.push({ doc, assets });
  });
  t.mock.restoreAll();
  const view = {
    dom: { parentElement: host }, focus() {},
    state: EditorState.create({ doc, selection: { anchor, head }, extensions: [history(), input] }),
    dispatch(spec) {
      const tr = spec instanceof Transaction ? spec : view.state.update(spec);
      view.state = tr.state;
      for (const listen of tr.state.facet(EditorView.updateListener)) {
        listen({ state: tr.state, docChanged: tr.docChanged, transactions: [tr] });
      }
    },
  };
  const plugin = mount(view);
  t.after(() => plugin.destroy());
  const key = (key, options) => handlers.keydown({ key, ...options }, view);
  const paste = (formats, files = []) => handlers.paste({ clipboardData: { files, getData: k => formats[k] ?? '' } }, view);
  return { view, host, props, changes, errors, key, paste, handlers };
}

test('CodeMirror Tab replaces a backward selection once and undo restores it', t => {
  const { view, key, changes } = editor(t, '💡旧值乙\n\t尾', 4, 2);
  const original = view.state;
  assert.equal(key('Tab'), true);
  assert.equal(changes.length, 1);
  assert.equal(view.state.doc.toString(), '💡\t乙\n\t尾');
  assert.equal(view.state.selection.main.empty, true);
  assert.equal(view.state.selection.main.head, 3);
  assert.ok(undo(view));
  assert.ok(view.state.doc.eq(original.doc));
  assert.ok(view.state.selection.eq(original.selection));
});

test('CodeMirror Shift+Tab clears a blank line without publishing no-op edits', t => {
  const { view, key, changes } = editor(t, '  \n尾', 2);
  for (let i = 0; i < 2; i++) assert.equal(key('Tab', { shiftKey: true }), true);
  assert.equal(changes.length, 1);
  assert.equal(view.state.doc.toString(), '\n尾');
  assert.equal(view.state.selection.main.head, 0);
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), '  \n尾');
});

test('read-only CodeMirror ignores indentation, rich paste and attachments', t => {
  const { view, key, paste, changes } = editor(t, '原文', 0, 2);
  view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) });
  assert.equal(key('Tab'), false);
  assert.equal(paste({ 'text/html': '<b>新</b>' }), false);
  assert.equal(paste({}, [new File(['PNG'], '图.png', { type: 'image/png' })]), false);
  assert.equal(changes.length, 0);
});

test('CodeMirror indents far from the start, retains backward selection and releases Tab until focus', t => {
  const prefix = 'line\n'.repeat(40000), pos = prefix.length;
  const original = prefix + '    ab\n    cd';
  const { view, key, handlers, changes } = editor(t, original, pos + 8, pos + 1);
  t.mock.method(view.state.doc, 'toString', assert.fail);
  view.compositionStarted = true;
  assert.equal(key('Tab'), false);
  view.compositionStarted = false;
  assert.equal(key('Escape'), true);
  assert.equal(key('Tab', { shiftKey: true }), false);
  assert.equal(changes.length, 0);
  handlers.focus();
  assert.equal(key('Tab', { shiftKey: true }), true);
  assert.equal(changes[0].doc.sliceString(pos), 'ab\ncd');
  const { anchor, head } = view.state.selection.main;
  assert.deepEqual([anchor, head], [pos + 3, pos]);
  assert.ok(undo(view));
  assert.equal(view.state.doc.sliceString(pos), '    ab\n    cd');
  assert.ok(redo(view));
  assert.equal(key('Tab'), true);
  assert.equal(view.state.doc.sliceString(pos), '    ab\ncd');
});

test('CodeMirror delegates plain/IME paste and isolates converted paste from subsequent typing', t => {
  const { view, key, paste, handlers, changes } = editor(t, '甲旧乙', 1, 2);
  const rich = { 'text/html': '<strong>新</strong>', 'text/plain': '新' };
  assert.equal(paste({ 'text/plain': 'code' }), false);
  key('V', { ctrlKey: true, shiftKey: true });
  assert.equal(paste(rich), false);
  handlers.keyup();
  view.compositionStarted = true;
  assert.equal(paste(rich), false);
  view.compositionStarted = false;
  assert.equal(paste(rich), true);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].doc.toString(), '甲**新**乙');
  view.dispatch({ ...view.state.replaceSelection('!'), userEvent: 'input.type' });
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), '甲**新**乙');
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), '甲旧乙');
});

test('CodeMirror publishes attachment bytes with the link once and checks the current drop target', t => {
  const { view, host, props, changes, errors, paste } = editor(t, '旧', 0, 1);
  const files = [new File(['PNG'], '图.png', { type: 'image/png' })];
  props.allowAssets = false;
  assert.equal(paste({}, files), true);
  assert.deepEqual(errors, ['md.assetFolder']);
  props.allowAssets = true;
  assert.equal(paste({}, files), true);
  assert.equal(changes.length, 1);
  const [{ doc, assets }] = changes;
  assert.equal(doc.toString(), `![图.png](assets/${assets[0].name})`);
  assert.ok(undo(view));
  assert.equal(changes[1].doc.toString(), '旧');
  assert.ok(redo(view));
  assert.ok(changes[2].doc.eq(doc));
  assert.equal(changes[2].assets, undefined);
  const drop = Object.assign(new Event('drop', { cancelable: true }), { dataTransfer: { files } });
  host.dispatchEvent(drop);
  assert.ok(drop.defaultPrevented);
  assert.equal(changes[3].assets.length, 2);
  const native = new CustomEvent('pi-md-attach', { detail: [{ type: 'application/pdf', name: 'a.pdf', data: btoa('PDF') }] });
  host.dispatchEvent(native);
  assert.equal(changes[4].assets.length, 3);
  assert.ok(changes[4].doc.toString().endsWith(`[a.pdf](assets/${changes[4].assets[2].name})`));
  props.documentId = 'other';
  host.dispatchEvent(native);
  assert.equal(changes.length, 5);
});
