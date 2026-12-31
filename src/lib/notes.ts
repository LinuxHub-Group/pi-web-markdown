import type { FilePayload, ViewMode } from "../types";

// A plain textarea cannot stay responsive on very large notes, so above this
// many characters a note opens as a read-only preview even if the file is
// writable. One constant to change if the editor ever virtualizes.
export const NOTE_EDIT_LIMIT = 256 * 1024;

/** A Markdown renderer is not a write grant. Fail closed for old servers too. */
export function editableNote(file: FilePayload | null | undefined): boolean {
  return file?.editable === true && file.kind === "markdown" && /[^/\\]\.md$/i.test(file.abs)
    && typeof file.content === "string" && !!file.version && file.content.length <= NOTE_EDIT_LIMIT;
}

export function documentMode(file: FilePayload | null, preferred: ViewMode): ViewMode {
  if (editableNote(file)) return preferred;
  return file?.kind === "text" ? "source" : "preview";
}

/** The initial choice follows the file, not the highlighter's fallback language. */
export function wrapsByDefault(file: FilePayload | null): boolean {
  return file?.kind === "markdown" || /\.(?:txt|rst|adoc)$/i.test(file?.name ?? "");
}

// Chromium runs one bidi pass over the whole textarea for `dir="auto"`; on a
// multi-megabyte note that pass never finishes. Above this size choose the
// direction from the first strong character instead.
export const AUTO_DIRECTION_LIMIT = 64 * 1024;

export function textDirection(text: string): "ltr" | "rtl" {
  const end = Math.min(text.length, 4096);
  for (let i = 0; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x590 && code <= 0x8ff || code >= 0xf9d && code <= 0xfdff || code >= 0xfe70 && code <= 0xfeff) return "rtl";
    if (code >= 0x41 && code <= 0x5a || code >= 0x61 && code <= 0x7a
      || code >= 0xc0 && code <= 0x2b8 || code >= 0x2e80 && code <= 0x9fff || code >= 0xac00 && code <= 0xd7af) return "ltr";
  }
  return "ltr";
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
  if (file?.editable === true && typeof file.content === "string" && file.content.length > NOTE_EDIT_LIMIT) {
    return "md.readOnlyEditor";
  }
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
