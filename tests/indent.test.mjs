import assert from 'node:assert/strict';
import test from 'node:test';
import { applyIndent, detectIndentUnit, indentEdit, indentShortcut } from '../src/lib/indent.ts';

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

// Simulate a browser command, not the platform's actual undo stack.
function simulate(value, from, to, outdent, native) {
  const commands = [];
  const changes = [];
  const editor = {
    value, selectionStart: from, selectionEnd: to, selectionDirection: 'backward',
    setSelectionRange(start, end, direction) {
      this.selectionStart = start;
      this.selectionEnd = end;
      this.selectionDirection = direction;
    },
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); },
    ownerDocument: {
      execCommand(name, _, text) {
        commands.push(name);
        if (!native) return false;
        editor.setRangeText(text ?? '', editor.selectionStart, editor.selectionEnd);
        return true;
      },
    },
  };
  editor.ownerDocument.activeElement = editor;
  applyIndent(editor, '  ', outdent, next => changes.push(next));
  return { commands, changes, editor };
}

test('one native command retains backward selection without a duplicate change, including deletion', () => {
  const { commands, changes, editor } = simulate('a\nb', 0, 3, false, true);
  assert.deepEqual(commands, ['insertText']);
  assert.deepEqual(changes, []);
  assert.equal(editor.value, '  a\n  b');
  assert.deepEqual([editor.selectionStart, editor.selectionEnd, editor.selectionDirection], [2, 7, 'backward']);
  const blank = simulate('  \n', 2, 2, true, true);
  assert.deepEqual(blank.commands, ['delete']);
  assert.equal(blank.editor.value, '\n');
  assert.equal(blank.editor.selectionStart, 0);
  assert.deepEqual(simulate('a', 1, 1, true, true).commands, []);
});

test('when the browser refuses the command, sync the changed draft exactly once', () => {
  const { changes, editor } = simulate('  a\n  b', 2, 7, true, false);
  assert.deepEqual(changes, ['a\nb']);
  assert.deepEqual([editor.selectionStart, editor.selectionEnd, editor.selectionDirection], [0, 3, 'backward']);
});
