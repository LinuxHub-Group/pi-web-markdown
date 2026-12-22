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
  content?: string;
}

export type ViewMode = "preview" | "source" | "split";
