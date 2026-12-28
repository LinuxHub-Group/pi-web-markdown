export interface TreeNode {
  name: string;
  /** Path relative to the reader's root folder, POSIX separators. */
  path: string;
  type: "dir" | "file";
  size?: number;
  children?: TreeNode[] | null;
}

export interface RootInfo {
  root: string;
  name: string;
}

export type FileKind = "markdown" | "text" | "image" | "audio" | "video" | "pdf" | "binary" | "toolarge";

export interface FilePayload {
  path: string;
  abs: string;
  dir: string;
  name: string;
  size: number;
  mtime: number;
  language: string;
  kind: FileKind;
  /** True only for writable, text-encoded .md notes authorized by the service. */
  editable: boolean;
  readOnlyReason?: "extension" | "access" | "size" | "encoding" | "lineEndings" | "binary";
  content?: string;
  /** Content revision of the raw bytes read by the file service. */
  version?: string;
}

export type ViewMode = "preview" | "source" | "split";

/** Inline create / rename in progress in the file tree. */
export type TreeEdit =
  | { kind: "create-file" | "create-dir"; parent: string }
  | { kind: "rename"; path: string; type: "dir" | "file"; name: string };

/** Row that a file tree context menu was opened on. */
export type TreeMenuTarget =
  | { type: "root"; blank: boolean }
  | { type: "dir"; path: string; name: string }
  | { type: "file"; path: string; name: string };

/** Entry waiting for the delete confirmation dialog. */
export interface DeleteTarget {
  path: string;
  name: string;
  type: "dir" | "file";
}
