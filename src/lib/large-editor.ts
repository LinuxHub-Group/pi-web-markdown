import { Compartment, EditorState, type EditorSelection } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap, standardKeymap } from "@codemirror/commands";
import type { VirtualProps } from "@/components/VirtualEditor";
import { documentString, rememberBaseline } from "./documents";
import { largeInput } from "./large-input";
import { textDirection } from "./notes";
import { label } from "./ui-labels";

// A saved file payload or an immutable draft identifies the exact document.
// Keep only its selection across view switches, never a detached EditorView.
const selections = new WeakMap<object, EditorSelection>();
const identity = ({ content, file }: VirtualProps) => typeof content === "string" ? file : content;

export function mountEditor(host: HTMLElement, get: () => VirtualProps) {
  const wrapping = new Compartment();
  let previous = get();
  const wrap = () => get().wrapLines === false ? [] : EditorView.lineWrapping;
  const input = largeInput(get, (doc, assets) => get().onChange(doc, assets));
  function createState() {
    const props = get();
    const selection = selections.get(identity(props));
    return EditorState.create({
      doc: props.content,
      selection: selection && selection.main.to <= props.content.length ? selection : undefined,
      extensions: [
        input, history(), keymap.of([...historyKeymap, ...standardKeymap]),
        EditorState.tabSize.of(2), wrapping.of(wrap()),
        EditorView.contentAttributes.of({ spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
      ],
    });
  }
  const view = new EditorView({ state: createState(), parent: host });
  function attributes() {
    view.contentDOM.dir = textDirection(view.state.doc.sliceString(0, 4096));
    view.contentDOM.setAttribute("aria-label", label(get().locale, "md.editorLabel"));
  }
  function recordBaseline({ file, content }: VirtualProps) {
    if (typeof content === "string" && content === file.content) rememberBaseline(file, view.state.doc);
  }
  attributes();
  recordBaseline(previous);
  return {
    focus() { view.focus(); },
    scrollDOM: view.scrollDOM,
    get doc() { return view.state.doc; },
    get lines() { return view.state.doc.lines; },
    lineAtTop() {
      const y = Math.max(0, view.scrollDOM.scrollTop - view.documentPadding.top);
      const block = view.lineBlockAtHeight(y);
      const line = view.state.doc.lineAt(block.from).number;
      return line + Math.max(0, Math.min(1, (y - block.top) / Math.max(1, block.height)));
    },
    topForLine(line: number) {
      const doc = view.state.doc;
      const number = Math.max(1, Math.min(doc.lines, Math.floor(line)));
      const block = view.lineBlockAt(doc.line(number).from);
      return view.documentPadding.top + block.top + Math.max(0, Math.min(1, line - number)) * block.height;
    },
    sync() {
      const props = get();
      // Normal typing gives React the very same immutable Text, no round trip through strings.
      // A successful save may replace it with the same string: retain selection and undo.
      if (props.content !== previous.content && props.content !== view.state.doc &&
          !(typeof props.content === "string" && props.content.length === view.state.doc.length && props.content === documentString(view.state.doc))) {
        const top = view.scrollDOM.scrollTop;
        view.setState(createState());
        view.scrollDOM.scrollTop = top;
        attributes();
      } else if (props.wrapLines !== previous.wrapLines) {
        view.dispatch({ effects: wrapping.reconfigure(wrap()) });
      }
      if (props.locale !== previous.locale) attributes();
      if (props.file !== previous.file || props.content !== previous.content) recordBaseline(props);
      previous = props;
    },
    reveal(start: number, end: number) {
      const limit = view.state.doc.length;
      const anchor = Math.min(start, limit);
      view.dispatch({
        selection: { anchor, head: Math.min(end, limit) },
        effects: EditorView.scrollIntoView(anchor, { y: "center" }),
      });
    },
    destroy() {
      selections.set(identity(previous), view.state.selection);
      view.destroy();
    },
  };
}
