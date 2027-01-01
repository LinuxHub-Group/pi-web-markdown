import type { FilePayload, ViewMode } from "../types";

// Delay expensive snapshots above this UTF-16 length; all editable notes use CodeMirror.
export const LARGE_NOTE_THRESHOLD = 256 * 1024;

/** A Markdown renderer is not a write grant. Fail closed for old servers too. */
export function editableNote(file: FilePayload | null | undefined): boolean {
  return file?.editable === true && file.kind === "markdown" && /[^/\\]\.md$/i.test(file.abs)
    && typeof file.content === "string" && !!file.version;
}

export function documentMode(file: FilePayload | null, preferred: ViewMode): ViewMode {
  if (editableNote(file)) return preferred;
  return file?.kind === "text" ? "source" : "preview";
}

/** The initial choice follows the file, not the highlighter's fallback language. */
export function wrapsByDefault(file: FilePayload | null): boolean {
  return file?.kind === "markdown" || /\.(?:txt|rst|adoc)$/i.test(file?.name ?? "");
}

export function textDirection(text: string): "ltr" | "rtl" {
  // Skip Markdown punctuation, digits and BOM. Only test the first letter or
  // explicit direction mark, so CJK headings retain their leading # and links.
  const first = text.slice(0, 4096).match(/[\p{Letter}\u061C\u200E\u200F]/u)?.[0];
  return first && /[\u0590-\u08FF\u200F\uFB1D-\uFDFF\uFE70-\uFEFC]/u.test(first) ? "rtl" : "ltr";
}

// An extremely wide line can exceed the browser's layout width. Force soft
// wrap for this read-only fallback and don't offer a toggle that cannot work.
export function needsSafeWrap(text: string): boolean {
  const limit = 512 * 1024;
  for (let start = 0; start + limit < text.length;) {
    const end = start + limit;
    const newline = Math.max(text.lastIndexOf("\n", end), text.lastIndexOf("\r", end));
    if (newline < start) return true;
    start = newline + 1;
  }
  return false;
}

export function readOnlyMessage(file: FilePayload | null): string {
  switch (file?.readOnlyReason) {
    case "access": return "md.readOnlyAccess";
    case "size": return "md.readOnlySize";
    case "encoding": return "md.readOnlyEncoding";
    case "lineEndings": return "md.readOnlyEndings";
    case "binary": return "md.readOnlyBinary";
    case "extension": return "md.onlyNotes";
    default: return file && /\.md$/i.test(file.abs) ? "md.readOnly" : "md.onlyNotes";
  }
}

/** Preserve dots inside a title (e.g. hardware V1.2), not user-supplied paths. */
export function noteName(value: string): string {
  const stem = value.trim().replace(/\.md$/i, "").trimEnd();
  if (!stem || /^[.]|[.]$|[\x00-\x1f<>:"|?*\\/]/.test(stem)) return "";
  return `${stem}.md`;
}

export function creationShortcut(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "isComposing" | "keyCode">) {
  if (event.isComposing || event.keyCode === 229 || event.altKey || !(event.ctrlKey || event.metaKey)
    || event.key.toLowerCase() !== "n") return null;
  return event.shiftKey ? "create-dir" : "create-file";
}
