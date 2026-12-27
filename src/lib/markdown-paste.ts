import type { Element, Root } from "hast";
import { fromHtml } from "hast-util-from-html";
import { sanitize } from "hast-util-sanitize";
import { toMdast } from "hast-util-to-mdast";
import { gfmTableToMarkdown } from "mdast-util-gfm-table";
import { toMarkdown } from "mdast-util-to-markdown";

// Paste runs synchronously while the native selection and undo transaction are
// still available. For unusually large fragments leave the plain paste alone.
const maxFragmentLength = 1024 * 1024;
const maxTableCells = 10_000;
const tableExtension = gfmTableToMarkdown({ tablePipeAlign: false });

// Only explicit TSV, never guess from tabs in plain text (e.g. indented C).
function simpleTsv(value: string): string | null {
  if (!value || value.length > maxFragmentLength || value.includes('"')) return null;
  const lines = value.replace(/\r?\n$/, "").split(/\r?\n/);
  if (lines.length < 2 || lines.length > maxTableCells / 2) return null;
  const rows = lines.map((line) => line.split("\t"));
  const width = rows[0].length;
  if (width < 2 || width * rows.length > maxTableCells || rows.some((row) => row.length !== width)) return null;
  return toMarkdown({
    type: "table",
    children: rows.map((row) => ({
      type: "tableRow",
      children: row.map((cell) => ({ type: "tableCell", children: [{ type: "text", value: cell }] })),
    })),
  }, { extensions: [tableExtension] }).trimEnd();
}

function prepareFragment(node: Root | Element, table?: { width: number; rows: number }): boolean {
  let formatted = false;
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "a" && !child.properties.href) child.tagName = "span";
    if (child.tagName === "table" && table) throw new Error("Nested table");
    if (child.tagName === "tr" && table) {
      const cells = child.children.filter((item) => item.type === "element");
      // GFM serialization pads short rows to the widest row.
      table.width = Math.max(table.width, cells.length);
      table.rows++;
      if (table.width * table.rows > maxTableCells) throw new Error("Large table");
      // Excel commonly puts every row in tbody and uses td even for the header.
      if (table.rows === 1) for (const cell of cells) cell.tagName = "th";
    }
    if (Number(child.properties.rowSpan ?? 1) !== 1 || Number(child.properties.colSpan ?? 1) !== 1) {
      throw new Error("Merged cells");
    }
    if (!["div", "span", "p", "br"].includes(child.tagName)) formatted = true;
    const context = child.tagName === "table" ? { width: 0, rows: 0 } : table;
    if (prepareFragment(child, context)) formatted = true;
  }
  return formatted;
}

function htmlToMarkdown(html: string, hasPlain: boolean): string | null {
  // parse5 builds data only, never a browser DOM that could fetch images or frames.
  const tree = sanitize(fromHtml(html, { fragment: true }), {
    tagNames: [
      "div", "span", "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote",
      "ul", "ol", "li", "b", "strong", "i", "em", "pre", "code", "a",
      "table", "thead", "tbody", "tfoot", "tr", "th", "td",
    ],
    strip: ["script", "style", "iframe", "object", "template", "svg", "form", "noscript", "title"],
    attributes: {
      a: ["href"], ol: ["start"], code: [["className", /^language-[\w+#.-]+$/]],
      td: ["rowSpan", "colSpan"], th: ["rowSpan", "colSpan"],
    },
    protocols: { href: ["http", "https", "mailto"] },
  });
  if (tree.type !== "root") return null;
  // Editors often attach a span-only styling layer to source code. Prefer the
  // original text then, rather than collapsing its indentation or escaping it.
  if (!prepareFragment(tree) && hasPlain) return null;
  const markdown = toMarkdown(toMdast(tree), {
    bullet: "-", listItemIndent: "one", fences: true,
    extensions: [tableExtension],
  });
  return markdown.trimEnd() || null;
}

/** null means use the textarea's native paste, including its undo history. */
export function markdownPaste(data: Pick<DataTransfer, "getData">): string | null {
  try {
    const plain = data.getData("text/plain");
    const markdown = data.getData("text/markdown") || data.getData("text/x-markdown");
    if (markdown) return markdown === plain ? null : markdown;
    const html = data.getData("text/html");
    if (!html) return simpleTsv(data.getData("text/tab-separated-values"));
    if (html.length > maxFragmentLength) return null;
    const result = htmlToMarkdown(html, Boolean(plain));
    return result === plain ? null : result;
  } catch {
    // Never log clipboard data or swallow the user's original plain text.
    return null;
  }
}

/** Called only for a user paste in the focused, editable Markdown textarea. */
export function pasteIntoEditor(
  event: Pick<ClipboardEvent, "clipboardData" | "preventDefault">,
  editor: HTMLTextAreaElement,
  onChange: (value: string) => void,
): void {
  if (editor.readOnly || !event.clipboardData) return;
  const text = markdownPaste(event.clipboardData);
  if (text === null) return;

  event.preventDefault();
  insertEditorText(editor, text, onChange);
}

export function insertEditorText(editor: HTMLTextAreaElement, text: string, onChange: (value: string) => void): void {
  // WebView2/Chromium: one native edit replaces the selection, moves the caret,
  // emits input for React and keeps Ctrl+Z. setRangeText alone loses native undo.
  const doc = editor.ownerDocument;
  try {
    if (doc.activeElement === editor && doc.execCommand("insertText", false, text)) return;
  } catch { /* Unsupported browser: keep the edit even without native undo. */ }
  editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, "end");
  onChange(editor.value);
}
