import { isolateHistory } from "@codemirror/commands";
import { Annotation, Prec, type ChangeSpec, type Extension, type Text } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { nativeDropFiles, prepareEditorAssets, type AttachmentProps } from "../hooks/useAttachments.ts";
import { clipboardAssets, type DraftAsset } from "./attachments.ts";
import { detectIndentUnit, indentEdit, indentShortcut } from "./indent.ts";
import { markdownPaste } from "./markdown-paste.ts";

// Only the insertion carries bytes. Undo/redo edit the links while the tab
// retains its pending assets, just like an ordinary change in the textarea.
const insertedAssets = Annotation.define<DraftAsset[]>();

function insert(view: EditorView, text: string, userEvent: string, assets?: DraftAsset[]) {
  view.dispatch({
    ...view.state.replaceSelection(text), userEvent, scrollIntoView: true,
    annotations: [isolateHistory.of("full"), ...(assets ? [insertedAssets.of(assets)] : [])],
  });
}

function indent(view: EditorView, unit: string, outdent: boolean) {
  const { doc, selection } = view.state;
  const { from, to } = selection.main;
  const first = doc.lineAt(from);
  if (!outdent && to <= first.to) {
    const edit = indentEdit(first.text, from - first.from, to - first.from, unit, false);
    if (edit) insert(view, edit.text, "input.indent");
    return;
  }

  // Keep unchanged text out of the changeset so CM can map both selection
  // endpoints (including backward selections) through the edit and redo.
  const changes: ChangeSpec[] = [];
  const last = doc.lineAt(to > from ? to - 1 : to);
  let pos = first.from;
  for (const line of doc.iterLines(first.number, last.number + 1)) {
    // Include a line break to request block indentation, not caret insertion.
    const prefix = line.slice(0, Math.max(4, unit.length)) + "\n";
    const edit = indentEdit(prefix, 0, prefix.length, unit, outdent);
    if (edit) changes.push({ from: pos + edit.start, to: pos + edit.end, insert: edit.text });
    pos += line.length + 1;
  }
  if (changes.length) view.dispatch({
    changes, userEvent: "input.indent", annotations: isolateHistory.of("full"), scrollIntoView: true,
  });
}

export function largeInput(get: () => AttachmentProps, change: (doc: Text, assets?: DraftAsset[]) => void): Extension {
  let plainPaste = false, released = false;
  let unit: string | undefined;

  function attach(view: EditorView, files: File[] | null, userEvent: string) {
    if (view.state.readOnly || view.compositionStarted) return;
    const prepared = prepareEditorAssets(files, get());
    if (!prepared) return;
    view.focus();
    insert(view, prepared.text, userEvent, prepared.assets);
  }

  return [
    EditorView.updateListener.of(({ docChanged, state, transactions }) => {
      if (!docChanged) return;
      let assets: DraftAsset[] | undefined;
      for (const tr of transactions) assets = tr.annotation(insertedAssets) ?? assets;
      change(state.doc, assets);
    }),
    // Handle Escape before the default keymap simplifies a selection.
    Prec.high(EditorView.domEventHandlers({
      focus() { released = false; },
      blur() { plainPaste = false; },
      keyup() { plainPaste = false; },
      keydown(event, view) {
        plainPaste = (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v";
        if (view.state.readOnly) return false;
        const action = indentShortcut(event, view.compositionStarted, released);
        if (!action) return false;
        if (action === "release") { released = true; return true; }
        // Sample once, near the selection, rather than flattening a large draft.
        const { doc, selection } = view.state;
        const pos = selection.main.from;
        unit ??= detectIndentUnit(doc.sliceString(Math.max(0, pos - 32768), pos + 32768));
        indent(view, unit, action === "outdent");
        return true;
      },
      paste(event, view) {
        const data = event.clipboardData;
        if (!data || plainPaste || view.state.readOnly || view.compositionStarted) return false;
        const files = clipboardAssets(data);
        if (files.length) {
          attach(view, files, "input.paste");
        } else {
          const text = markdownPaste(data);
          if (text === null) return false;
          insert(view, text, "input.paste");
        }
        return true;
      },
    })),
    ViewPlugin.define(view => {
      // setState can install a new baseline while reusing this extension.
      unit = undefined;
      released = plainPaste = false;
      const host = view.dom.parentElement ?? view.dom;
      // Cover the whole scroller and intercept files before CM reads them as
      // text. Non-file drags still go through CM's normal move/copy handling.
      const dragover = (event: DragEvent) => {
        if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
      };
      const drop = (event: DragEvent) => {
        const files = event.dataTransfer?.files;
        if (!files?.length) return;
        event.preventDefault();
        attach(view, Array.from(files), "input.drop");
      };
      const receive = (event: Event) => {
        if (host.dataset.dropId === get().documentId) attach(view, nativeDropFiles(event), "input.drop");
      };
      host.addEventListener("dragover", dragover, true);
      host.addEventListener("drop", drop, true);
      host.addEventListener("pi-md-attach", receive);
      return { destroy() {
        host.removeEventListener("dragover", dragover, true);
        host.removeEventListener("drop", drop, true);
        host.removeEventListener("pi-md-attach", receive);
      } };
    }),
  ];
}
