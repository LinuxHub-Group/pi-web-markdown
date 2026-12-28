// Count nonblank lines, not indentation levels. A single space is often
// alignment (e.g. a block comment); don't infer a one-space indent from it.
export function detectIndentUnit(text: string): string {
  let tabs = 0;
  let spaces = 0;
  let width = Infinity;
  for (const [prefix] of text.matchAll(/^[ \t]+(?=[^ \t\r\n])/gm)) {
    if (tabs + spaces >= 4096) break; // Bound the sample for dense, multi-megabyte notes.
    if (prefix[0] === "\t") {
      tabs++;
    } else {
      spaces++;
      const run = prefix.indexOf("\t");
      const size = run < 0 ? prefix.length : run;
      if (size > 1) width = Math.min(width, size);
    }
  }
  return tabs > spaces ? "\t" : " ".repeat(Number.isFinite(width) ? Math.min(8, width) : 2);
}

export function indentShortcut(event: KeyboardEvent, composing: boolean, released: boolean) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey ||
      composing || event.isComposing || event.keyCode === 229) return null;
  if (event.key === "Escape" && !event.shiftKey) return "release";
  if (event.key !== "Tab" || released) return null;
  return event.shiftKey ? "outdent" : "indent";
}

function lineStart(value: string, position: number) {
  return position === 0 ? 0 : value.lastIndexOf("\n", position - 1) + 1;
}

function indentDelta(value: string, at: number, unit: string, outdent: boolean) {
  if (at === value.length || value[at] === "\n") return 0;
  if (!outdent) return unit.length;
  if (value[at] === "\t") return -1;
  const width = unit === "\t" ? 4 : unit.length;
  let size = 0;
  while (size < width && value[at + size] === " ") size++;
  return -size;
}

// Textarea offsets are UTF-16 with LF line endings. Return a single replacement
// and the new endpoints, retaining partial selections (even inside an indent).
export function indentEdit(value: string, from: number, to: number, unit: string, outdent: boolean) {
  if (!outdent && !value.slice(from, to).includes("\n")) {
    const caret = from + unit.length;
    return { start: from, end: to, text: unit, from: caret, to: caret };
  }

  const start = lineStart(value, from);
  // A selection ending just after a newline doesn't touch the following line.
  const last = lineStart(value, to > from ? to - 1 : to);
  let nextFrom = from;
  let nextTo = to;
  let end = start;
  let text = "";
  // Copy only between changed prefixes. Shift+Tab on a long single line
  // deletes just its indent, without selecting and reinserting the whole line.
  for (let at = start; at <= last; at = value.indexOf("\n", at) + 1) {
    const delta = indentDelta(value, at, unit, outdent);
    if (delta) {
      text += value.slice(end, at) + (outdent ? "" : unit);
      end = outdent ? at - delta : at;
      if (at === start) nextFrom = Math.max(start, from + delta);
      // Clamp a partial outdent to the beginning of the last selected line.
      nextTo += at === last ? Math.max(delta, last - to) : delta;
    }
    if (at === last) break;
  }
  return !text && end === start ? null : { start, end, text, from: nextFrom, to: nextTo };
}

export function applyIndent(editor: HTMLTextAreaElement, unit: string, outdent: boolean, change: (value: string) => void) {
  const edit = indentEdit(editor.value, editor.selectionStart, editor.selectionEnd, unit, outdent);
  if (!edit) return;
  const direction = editor.selectionDirection;
  editor.setSelectionRange(edit.start, edit.end);
  // Like paste, use a single native edit for undo and let React receive input.
  // Removing the only indent on a blank line needs delete, not empty insertText.
  const doc = editor.ownerDocument;
  let applied = false;
  try {
    applied = doc.activeElement === editor && (edit.text
      ? doc.execCommand("insertText", false, edit.text)
      : doc.execCommand("delete"));
  } catch { /* Browser without editing commands. */ }
  if (!applied) {
    editor.setRangeText(edit.text, edit.start, edit.end, "end");
    change(editor.value);
  }
  editor.setSelectionRange(edit.from, edit.to, direction);
}
