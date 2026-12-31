import type { FilePayload } from "../types";
import type { Text } from "@codemirror/state";
import type { Draft } from "./drafts";
import { editableNote } from "./notes.ts";
import { referencedAssets, type DraftAsset } from "./attachments.ts";

// Keep CodeMirror's immutable tree on the input path; only flatten it at text boundaries.
export type DocumentText = string | Text;

// Split preview, outline, backup and save often request the same revision.
// A weak key lets the flattened copy go with its immutable editor snapshot.
const strings = new WeakMap<Text, string>();
export function documentString(text: DocumentText): string {
  if (typeof text === "string") return text;
  let value = strings.get(text);
  if (value === undefined) {
    value = text.toString();
    strings.set(text, value);
  }
  return value;
}

// A mounted clean editor already holds the disk text as a tree. Reuse its
// shared branches for equal-length replacements and undo, not a full string.
const baselines = new WeakMap<FilePayload, Text>();
export function rememberBaseline(file: FilePayload, doc: Text) {
  baselines.set(file, doc);
}

export interface OpenTab {
  id: string; // independent of renames and never reused after close
  root: string;
  key: string;
  abs: string;
  file: FilePayload | null;
  draft: DocumentText | null;
  assets?: DraftAsset[];
  loading: boolean;
  error: string | null;
  saving?: boolean;
  wrapLines?: boolean;
  saveFeedback?: { saved: true } | { saved: false; message: string };
  conflict?: { disk: FilePayload | null };
}

export interface SavedFile { version: string; size: number; mtime: number }

export function tabIsDirty(tab: OpenTab): boolean {
  return tab.draft !== null;
}

export function canSaveTab(tab: OpenTab): boolean {
  return tabIsDirty(tab) && editableNote(tab.file) && !tab.saving && !tab.conflict;
}

function matches(text: DocumentText | null, baseline?: string): boolean {
  return text != null && text.length === baseline?.length && documentString(text) === baseline;
}

export function editTab(tab: OpenTab, text: DocumentText): OpenTab {
  if (!editableNote(tab.file)) return tab;
  // While B is being saved, even undoing to A is a subsequent edit.
  const baseline = tab.file && baselines.get(tab.file);
  const clean = !tab.saving && !tab.conflict && (baseline && typeof text !== "string"
    ? baseline.eq(text) : matches(text, tab.file?.content));
  return { ...tab, draft: clean ? null : text, saveFeedback: undefined };
}

/** A refresh never silently rebases a dirty draft. The editor continues to use
 * file.version from before the first keystroke, not the latest SSE notification. */
export function observeFile(tab: OpenTab, disk: FilePayload | null, error: string | null = null): OpenTab {
  if (tab.saving) return tab;
  if (tab.draft !== null && (disk?.content == null || !matches(tab.draft, disk.content) || referencedAssets(disk.content, tab.assets).length)) {
    // A mode/ACL change can revoke editability without changing the bytes. Keep
    // the draft and its baseline, but route it to copy/save-as until writable.
    const sameVersion = disk?.version && disk.version === tab.file?.version;
    const file = sameVersion ? disk : tab.file && disk && !editableNote(disk)
      ? { ...tab.file, editable: false, readOnlyReason: disk.readOnlyReason } : tab.file;
    const unchanged = sameVersion && editableNote(disk);
    return { ...tab, file, loading: false, error, conflict: unchanged ? undefined : { disk } };
  }
  return { ...tab, file: disk, draft: null, loading: false, error, conflict: undefined };
}

export function savedTab(tab: OpenTab, text: string, saved: SavedFile): OpenTab {
  if (!tab.file) return tab;
  const written = new Set(referencedAssets(text, tab.assets));
  const unchanged = matches(tab.draft, text);
  return {
    ...tab, saving: false, conflict: undefined, error: null,
    saveFeedback: unchanged ? { saved: true } : undefined,
    assets: tab.assets?.filter(asset => !written.has(asset)),
    file: { ...tab.file, ...saved, content: text },
    draft: unchanged ? null : tab.draft,
  };
}

export function snapshot(tab: OpenTab): Draft | null {
  if (tab.draft === null || !tab.file?.version) return null;
  const content = documentString(tab.draft);
  const assets = referencedAssets(content, tab.assets);
  return { key: tab.id, root: tab.root, abs: tab.abs, version: tab.file.version,
    content, time: Date.now(), ...(assets.length ? { assets } : {}) };
}

// Legacy text drafts stay accessible for copying/export, never for in-place saves.
export function recoveredTab(tab: OpenTab, draft: Draft): OpenTab {
  if (tabIsDirty(tab) || tab.saving || tab.root !== draft.root || tab.abs !== draft.abs) return tab;
  if (tab.file?.content === draft.content && !draft.assets?.length) return tab;
  const disk = tab.file;
  const slash = tab.abs.lastIndexOf("/");
  const file: FilePayload = disk?.content !== undefined ? disk : {
    abs: tab.abs, dir: tab.abs.slice(0, slash), name: tab.abs.slice(slash + 1), path: "",
    size: 0, mtime: 0, content: "", editable: false, language: "markdown", kind: "text",
  };
  return {
    ...tab, id: draft.key, file: { ...file, version: draft.version }, loading: false, error: null,
    draft: draft.content, assets: draft.assets,
    conflict: editableNote(disk) && disk?.version === draft.version ? undefined : { disk },
  };
}
