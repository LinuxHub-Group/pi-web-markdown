import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { lineBreaks } from "@/lib/preview-sections";
import { useReading } from "@/hooks/useReading";
import { creationShortcut, documentMode, editableNote, noteName, readOnlyMessage, wrapsByDefault } from "@/lib/notes";
import { copyText } from "@/lib/clipboard";
import { NoteActions, NoteTitle } from "@/components/NoteActions";
import { EmptyWorkspace, OpenActions, WorkspaceIcon } from "@/components/WorkspaceActions";
import { assetPayload } from "@/lib/attachments";
import { SearchField, SearchPanel } from "@/components/SearchPanel";
import { useI18n } from "@/hooks/useI18n";
import { useDocuments } from "@/hooks/useDocuments";
import { documentString, editTab, recoveredTab, tabIsDirty, type OpenTab } from "@/lib/documents";
import { discardDraft, listDrafts, type Draft } from "@/lib/drafts";
import { FileApiError, fileRequest } from "@/lib/file-api";
import { ConflictBar, RecoveryDialog } from "@/components/RecoveryDialog";
import { label } from "@/lib/ui-labels";
import { DeleteDialog } from "@/components/DeleteDialog";
import { EntryDialog } from "@/components/EntryDialog";
import { FilePanel } from "@/components/FilePanel";
import { OpenFiles, tabStatus, type OpenFileItem, type TabStatus } from "@/components/OpenFiles";
import { FileSwitcher } from "@/components/FileSwitcher";
import { SettingsDialog } from "@/components/SettingsDialog";
import { Viewer } from "@/components/Viewer";
import { absoluteClipboardPath, getFileDirectory, getFileName, joinFilePath, normalizeFilePathSlashes } from "@/lib/file-paths";
import type { DeleteTarget, FilePayload, RootInfo, TreeEdit, TreeMenuTarget, TreeNode, ViewMode } from "@/types";

// Draft text changes on every editor transaction. The tree only needs to see
// transitions such as clean → dirty, saving, or a disk conflict.
const SidebarTree = memo(FilePanel, (previous, next) => {
  for (const key of Object.keys(next) as (keyof typeof next)[]) {
    if (key !== "openFiles" && previous[key] !== next[key]) return false;
  }
  const paths = Object.keys(next.openFiles);
  return paths.length === Object.keys(previous.openFiles).length && paths.every(path => {
    const a = previous.openFiles[path], b = next.openFiles[path];
    return a && a.dirty === b.dirty && a.canSave === b.canSave && a.saving === b.saving && a.conflict === b.conflict;
  });
});

function readStored(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function writeStored(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

const SIDEBAR_MIN = 220;
const SIDEBAR_MAX = 560;
// Leave the reading pane at least this wide when the window is small.
const SIDEBAR_RESERVED = 360;

function clampSidebarWidth(value: number): number {
  const max = Math.max(320, Math.min(SIDEBAR_MAX, window.innerWidth - SIDEBAR_RESERVED));
  return Math.round(Math.min(Math.max(value, SIDEBAR_MIN), max));
}

function defaultSidebarWidth(): number {
  return Math.round(Math.min(320, Math.max(276, window.innerWidth * 0.22)));
}

function loadSidebarWidth(): number | null {
  const raw = readStored("pi-md:sidebar-width");
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? clampSidebarWidth(value) : null;
}

function loadExpanded(): Set<string> {
  const raw = readStored("pi-md:expanded");
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((item): item is string => typeof item === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function saveExpanded(set: ReadonlySet<string>): void {
  writeStored("pi-md:expanded", JSON.stringify([...set]));
}

function collectFiles(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const node of nodes) {
    if (node.type === "file") out.push(node);
    else if (node.children) collectFiles(node.children, out);
  }
  return out;
}

function collectDirs(nodes: TreeNode[], out: Set<string> = new Set()): Set<string> {
  for (const node of nodes) {
    if (node.type !== "dir") continue;
    out.add(node.path);
    if (node.children) collectDirs(node.children, out);
  }
  return out;
}

function pickDefaultFile(files: TreeNode[]): string | null {
  const readme = files.find((item) => /^readme\.(md|markdown|mdx|mdown)$/i.test(item.name))
    ?? files.find((item) => /\.(md|markdown|mdx|mdown)$/i.test(item.name));
  return readme?.path ?? files[0]?.path ?? null;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Turn a failed create / rename response into a short localized message. */
function actionError(locale: string, cause: unknown, fallbackKey: string): string {
  const code = cause instanceof FileApiError ? cause.code : "";
  const prefix = label(locale, fallbackKey);
  if (code === "trash_retained" && cause instanceof FileApiError) {
    return label(locale, "md.trashRetained").replace("{folder}", `pi-md-recover-${cause.recoveryId}`);
  }
  if (code === "trash_changed") return label(locale, "md.trashChanged");
  if (code === "storage_full") return label(locale, "md.trashNoSpace");
  if (code === "exists") return `${prefix}: ${label(locale, "md.nameExists")}`;
  if (code === "invalid_name" || code === "invalid_parent") return `${prefix}: ${label(locale, "md.invalidName")}`;
  if (code === "forbidden") return `${prefix}: ${label(locale, "md.forbidden")}`;
  if (code === "not_found") return `${prefix}: ${label(locale, "md.notFound")}`;
  const detail = cause instanceof Error ? cause.message : String(cause);
  return `${prefix}: ${detail}`;
}

function trimTrailingSlash(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  if (normalized === "/" || /^[a-zA-Z]:\/$/.test(normalized)) return normalized;
  return normalized.replace(/\/+$/, "");
}

/** Stable tab identity: absolute path in POSIX form, case-folded on Windows. */
function pathKey(abs: string): string {
  const normalized = trimTrailingSlash(abs);
  return /^[a-zA-Z]:/.test(normalized) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized;
}

/** Path of `abs` inside `rootDir`, or null when it lives elsewhere. */
function relativeToRoot(abs: string, rootDir: string): string | null {
  if (!rootDir) return null;
  const file = trimTrailingSlash(abs);
  const root = trimTrailingSlash(rootDir);
  const caseInsensitive = /^[a-zA-Z]:/.test(file) || /^[a-zA-Z]:/.test(root) || file.startsWith("//") || root.startsWith("//");
  const cmpFile = caseInsensitive ? file.toLowerCase() : file;
  const cmpRoot = caseInsensitive ? root.toLowerCase() : root;
  if (cmpFile === cmpRoot) return "";
  const prefix = cmpRoot.endsWith("/") ? cmpRoot : `${cmpRoot}/`;
  return cmpFile.startsWith(prefix) ? file.slice(prefix.length) : null;
}

function rootOfInfo(info: RootInfo | null): string {
  return info ? trimTrailingSlash(info.root.replace(/\\/g, "/")) : "";
}

type HostEvent =
  | { type: "openFiles"; paths?: unknown }
  | { type: "openFolder"; root?: string; name?: string };

export function App() {
  const { t, locale } = useI18n();
  const localeRef = useRef(locale);
  useEffect(() => { localeRef.current = locale; }, [locale]);

  const [info, setInfo] = useState<RootInfo | null>(null);
  const infoRef = useRef<RootInfo | null>(null);
  const [rootDir, setRootDir] = useState("");
  const rootDirRef = useRef("");
  const [tree, setTree] = useState<TreeNode[]>([]);
  const dirsRef = useRef<Set<string>>(new Set());
  useEffect(() => { dirsRef.current = collectDirs(tree); }, [tree]);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(loadExpanded);
  const [filter, setFilter] = useState("");
  const [panel, setPanel] = useState<"files" | "filter" | "search">("files");
  const [revision, setRevision] = useState(0);

  // File tree context menu and inline create / rename.
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; target: TreeMenuTarget } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  const [menuNotice, setMenuNotice] = useState<{ key: string } | null>(null);
  useEffect(() => {
    if (!menuNotice) return;
    const timeout = window.setTimeout(() => setMenuNotice(null), 2400);
    return () => window.clearTimeout(timeout);
  }, [menuNotice]);
  const [treeEdit, setTreeEdit] = useState<TreeEdit | null>(null);
  const treeEditRef = useRef<TreeEdit | null>(null);
  const [editValue, setEditValue] = useState("");
  const editValueRef = useRef("");
  const [editBusy, setEditBusy] = useState(false);
  const editBusyRef = useRef(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // A single file opened from outside the folder tree starts without a folder;
  // the desktop shell appends ?single=1 to the launch URL in that case.
  const [folderOpen, setFolderOpenState] = useState<boolean>(
    () => !new URLSearchParams(window.location.search).has("single"),
  );
  const folderOpenRef = useRef(folderOpen);

  const { tabs, tabsRef, commitTabs, updateTab, loadTab, saveTab, flushDrafts, saveNotice, setSaveNotice, draftFailed, setDraftFailed } = useDocuments(localeRef, folderOpenRef, rootDirRef);
  const [recovery, setRecovery] = useState<{ root: string; drafts: Draft[] } | null>(null);
  const treeRequest = useRef(0);
  const infoRequest = useRef(0);
  const [activeKey, setActiveKeyState] = useState<string | null>(null);
  const activeKeyRef = useRef<string | null>(null);

  const [temporaryMode, setTemporaryMode] = useState<ViewMode | null>(null);
  const focusNewNote = useRef<string | null>(null);
  const [mode, setMode] = useState<ViewMode>(() => {
    const stored = readStored("pi-md:mode");
    return stored === "source" || stored === "split" ? stored : "preview";
  });
  // The narrow drawer is temporary; it must not overwrite the pinned desktop layout.
  const [pinned, setPinned] = useState(() => readStored("pi-md:sidebar") !== "0");
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 720px)").matches);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebarOpen = narrow ? drawerOpen : pinned;
  const setSidebarOpen = narrow ? setDrawerOpen : setPinned;
  const sidebar = useRef<HTMLElement>(null);
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(() => loadSidebarWidth());
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const isDesktop = typeof window !== "undefined" && Boolean((window as unknown as { __PI_MD_DESKTOP__?: boolean }).__PI_MD_DESKTOP__);
  const reveal = (window as Window & { __PI_MD_REVEAL__?: (root: string, path: string) => Promise<boolean> }).__PI_MD_REVEAL__;
  const viewerRef = useRef<HTMLDivElement>(null);
  const [watching, setWatching] = useState(false);

  useEffect(() => { writeStored("pi-md:mode", mode); }, [mode]);
  useEffect(() => { writeStored("pi-md:sidebar", pinned ? "1" : "0"); }, [pinned]);
  useEffect(() => {
    if (sidebarWidth == null) return;
    const onResize = () => setSidebarWidth((current) => current == null ? current : clampSidebarWidth(current));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [sidebarWidth != null]);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 720px)");
    const resize = () => { setNarrow(media.matches); setDrawerOpen(false); };
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  const wasDrawerOpen = useRef(false);
  useLayoutEffect(() => {
    if (drawerOpen && !sidebar.current?.contains(document.activeElement)) {
      (searchButton.current ?? sidebar.current?.querySelector("input"))?.focus();
    } else if (wasDrawerOpen.current && !drawerOpen) {
      sidebarToggle.current?.focus({ preventScroll: true });
    }
    wasDrawerOpen.current = drawerOpen;
  }, [drawerOpen]);

  const applyInfo = useCallback((next: RootInfo | null) => {
    infoRef.current = next;
    setInfo(next);
    const dir = rootOfInfo(next);
    if (dir !== rootDirRef.current) {
      treeRequest.current++;
      setRecovery(null);
      setMenuNotice(null);
      setFilter("");
      setPanel("files");
      setDeleteTarget(null);
      setCtxMenu(null);
      treeEditRef.current = null;
      setTreeEdit(null);
      setTree([]);
    }
    rootDirRef.current = dir;
    setRootDir(dir);
  }, []);

  const setActiveKey = useCallback((key: string | null) => {
    if (activeKeyRef.current !== key) {
      flushDrafts();
      setTemporaryMode(null);
      focusNewNote.current = null;
      setSaveNotice(null);
    }
    activeKeyRef.current = key;
    setActiveKeyState(key);
  }, [flushDrafts, setSaveNotice]);

  const expandAncestors = useCallback((relPath: string) => {
    const parts = relPath.split("/");
    parts.pop();
    if (parts.length === 0) return;
    setExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      let path = "";
      for (const part of parts) {
        path = path ? `${path}/${part}` : part;
        if (!next.has(path)) { next.add(path); changed = true; }
      }
      if (!changed) return prev;
      saveExpanded(next);
      return next;
    });
  }, []);

  const toggleFolder = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path); else next.add(path);
      saveExpanded(next);
      return next;
    });
  }, []);

  /** Open `relPath` and every folder above it. */
  const expandDir = useCallback((relPath: string) => {
    if (!relPath) return;
    setExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      let path = "";
      for (const part of relPath.split("/")) {
        path = path ? `${path}/${part}` : part;
        if (!next.has(path)) { next.add(path); changed = true; }
      }
      if (!changed) return prev;
      saveExpanded(next);
      return next;
    });
  }, []);

  const clearTreeEdit = useCallback(() => {
    treeEditRef.current = null;
    setTreeEdit(null);
    editValueRef.current = "";
    setEditValue("");
    setEditError(null);
  }, []);

  const menuOrigin = useRef<HTMLElement | null>(null);
  const openTreeMenu = useCallback((target: TreeMenuTarget, x: number, y: number) => {
    menuOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCtxMenu({ x, y, target });
  }, []);

  const startCreate = useCallback((kind: "create-file" | "create-dir", parent: string) => {
    setCtxMenu(null);
    setPanel("files");
    setFilter("");
    if (parent) expandDir(parent);
    const edit: TreeEdit = { kind, parent };
    treeEditRef.current = edit;
    setTreeEdit(edit);
    editValueRef.current = "";
    setEditValue("");
    setEditError(null);
  }, [expandDir]);

  const startRename = useCallback((target: TreeMenuTarget) => {
    if (target.type === "root") return;
    setCtxMenu(null);
    const edit: TreeEdit = { kind: "rename", path: target.path, type: target.type, name: target.name };
    treeEditRef.current = edit;
    setTreeEdit(edit);
    editValueRef.current = target.name;
    setEditValue(target.name);
    setEditError(null);
  }, []);

  const requestDelete = useCallback((target: TreeMenuTarget) => {
    if (target.type === "root") return;
    setCtxMenu(null);
    clearTreeEdit();
    setDeleteError(null);
    setDeleteTarget({ path: target.path, name: target.name, type: target.type });
  }, [clearTreeEdit]);

  const loadTree = useCallback(async (): Promise<TreeNode[]> => {
    const seq = ++treeRequest.current;
    try {
      const data = await fileRequest<RootInfo & { entries: TreeNode[] }>("/api/tree");
      if (seq !== treeRequest.current || rootOfInfo(data) !== rootDirRef.current) return [];
      const entries: TreeNode[] = Array.isArray(data.entries) ? data.entries : [];
      setTree(entries);
      setRevision(value => value + 1);
      setTreeError(null);
      return entries;
    } catch (cause) {
      if (seq !== treeRequest.current) return [];
      setTreeError(`${label(localeRef.current, "md.treeFailed")}: ${String((cause as Error)?.message || cause)}`);
      return [];
    } finally {
      if (seq === treeRequest.current) setTreeLoading(false);
    }
  }, []);

  async function confirmDelete() {
    if (!deleteTarget || deleteBusy) return;
    const target = deleteTarget;
    const origin = rootDirRef.current;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await fileRequest("/api/delete", { path: target.path, root: origin });
      if (origin !== rootDirRef.current) return;
      reading.forget(joinFilePath(origin, target.path));
      const covers = (rel: string) => rel === target.path
        || (target.type === "dir" && rel.startsWith(`${target.path}/`));
      // Close every tab that pointed inside what was just removed.
      const root = rootDirRef.current;
      const prev = tabsRef.current;
      const removedKeys = new Set<string>();
      if (root) {
        for (const tab of prev) {
          const rel = relativeToRoot(tab.abs, root);
          if (rel && covers(rel)) removedKeys.add(tab.key);
        }
      }
      if (removedKeys.size > 0) {
        const next = prev.filter((tab) => !removedKeys.has(tab.key));
        commitTabs(() => next);
        const active = activeKeyRef.current;
        if (active && removedKeys.has(active)) {
          const start = prev.findIndex((tab) => tab.key === active);
          const pick = prev.slice(start + 1).find((tab) => !removedKeys.has(tab.key))
            ?? prev.slice(0, start).reverse().find((tab) => !removedKeys.has(tab.key))
            ?? null;
          setActiveKey(pick?.key ?? null);
        }
      }
      setExpanded((state) => {
        let changed = false;
        const next = new Set<string>();
        for (const path of state) {
          if (covers(path)) { changed = true; continue; }
          next.add(path);
        }
        if (!changed) return state;
        saveExpanded(next);
        return next;
      });
      const last = readStored("pi-md:last-file");
      if (last && covers(last)) {
        try { window.localStorage.removeItem("pi-md:last-file"); } catch { /* storage unavailable */ }
      }
      setDeleteTarget(null);
      await loadTree();
    } catch (cause) {
      if (origin !== rootDirRef.current) return;
      if (cause instanceof FileApiError && cause.code === "trash_retained") void loadTree();
      setDeleteError(actionError(localeRef.current, cause, "md.deleteFailed"));
    } finally {
      setDeleteBusy(false);
    }
  }

  const activateTab = useCallback((key: string) => {
    setActiveKey(key);
    const tab = tabsRef.current.find((item) => item.key === key);
    if (!tab) return;
    if (folderOpenRef.current) {
      const rel = relativeToRoot(tab.abs, rootDirRef.current);
      if (rel) {
        expandAncestors(rel);
        writeStored("pi-md:last-file", rel);
      }
    }
  }, [expandAncestors, setActiveKey]);

  const openAbs = useCallback((rawAbs: string) => {
    const abs = trimTrailingSlash(rawAbs);
    if (!abs) return;
    const key = pathKey(abs);
    if (tabsRef.current.some((tab) => tab.key === key)) {
      activateTab(key);
      return;
    }
    const root = relativeToRoot(abs, rootDirRef.current) ? rootDirRef.current : getFileDirectory(abs);
    const placeholder: OpenTab = { key, abs, id: crypto.randomUUID(), root, file: null, draft: null, loading: true, error: null };
    commitTabs((prev) => (prev.some((tab) => tab.key === key) ? prev : [...prev, placeholder]));
    setActiveKey(key);
    if (folderOpenRef.current) {
      const rel = relativeToRoot(abs, rootDirRef.current);
      if (rel) {
        expandAncestors(rel);
        writeStored("pi-md:last-file", rel);
      }
    }
    void loadTab(key, abs);
  }, [activateTab, commitTabs, expandAncestors, loadTab, setActiveKey]);

  const activeTab = tabs.find((tab) => tab.key === activeKey) ?? null;
  const file = activeTab?.file ?? null;
  const currentText = activeTab?.draft ?? file?.content ?? "";
  const editable = editableNote(file);
  const wrapLines = activeTab?.wrapLines ?? wrapsByDefault(file);
  const viewMode = documentMode(file, temporaryMode ?? mode);
  const reading = useReading({ viewerRef, abs: activeTab?.abs ?? "", root: folderOpen ? rootDir : "",
    documentId: activeTab?.id, content: currentText, mode: viewMode, ready: !!file, openAbs });

  // Wait for this exact placeholder to resolve, never for an unrelated tab or SSE update.
  useEffect(() => {
    if (!activeKey || focusNewNote.current !== activeKey || !file) return;
    focusNewNote.current = null;
    if (editable && !document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]')) {
      reading.focusSource();
    }
  }, [activeKey, editable, file]);
  const renameVisit = reading.rename;

  const openRelative = useCallback((rel: string) => {
    const root = rootDirRef.current;
    if (!rel || !root) return;
    openAbs(joinFilePath(root, rel));
  }, [openAbs]);

  const closeTab = useCallback((key: string) => {
    const prev = tabsRef.current;
    const index = prev.findIndex((tab) => tab.key === key);
    if (index < 0) return;
    const next = prev.filter((tab) => tab.key !== key);
    commitTabs(() => next);
    if (activeKeyRef.current === key) {
      const neighbor = next[index] ?? next[index - 1] ?? null;
      setActiveKey(neighbor?.key ?? null);
      if (neighbor && folderOpenRef.current) {
        const rel = relativeToRoot(neighbor.abs, rootDirRef.current);
        if (rel) {
          expandAncestors(rel);
          writeStored("pi-md:last-file", rel);
        }
      }
    }
  }, [commitTabs, expandAncestors, setActiveKey]);

  /** Apply a rename to open tabs in place: new keys/paths, drafts kept, file payload refreshed. */
  const applyRenameToTabs = useCallback((type: "dir" | "file", fromRel: string, toRel: string) => {
    const root = rootDirRef.current;
    if (!root) return;
    const fromAbs = joinFilePath(root, fromRel);
    const toAbs = joinFilePath(root, toRel);
    renameVisit(fromAbs, toAbs);
    const fromKey = pathKey(fromAbs);
    const fromPrefix = `${fromKey}/`;
    const remap = new Map<string, string>();
    const nextTabs = tabsRef.current.map((tab) => {
      const key = pathKey(tab.abs);
      let newAbs: string | null = null;
      if (key === fromKey) newAbs = toAbs;
      else if (type === "dir" && key.startsWith(fromPrefix)) {
        newAbs = joinFilePath(toAbs, tab.abs.slice(fromAbs.length + 1));
      }
      if (!newAbs) return tab;
      remap.set(tab.key, pathKey(newAbs));
      const slash = newAbs.lastIndexOf("/");
      const name = slash >= 0 ? newAbs.slice(slash + 1) : newAbs;
      const dir = slash >= 0 ? newAbs.slice(0, slash) : "";
      const file = tab.file
        ? { ...tab.file, abs: newAbs, name, dir, path: relativeToRoot(newAbs, root) ?? tab.file.path }
        : null;
      return { ...tab, key: pathKey(newAbs), abs: newAbs, file };
    });
    if (remap.size === 0) return;
    commitTabs(() => nextTabs);
    const active = activeKeyRef.current;
    if (active && remap.has(active)) setActiveKey(remap.get(active)!);
    for (const [oldKey, newKey] of remap) {
      if (oldKey === newKey) continue;
      const tab = nextTabs.find((item) => item.key === newKey);
      if (tab) void loadTab(newKey, tab.abs, { silent: true });
    }
  }, [commitTabs, loadTab, renameVisit, setActiveKey]);

  const commitTreeEdit = useCallback(async (): Promise<void> => {
    const edit = treeEditRef.current;
    if (!edit || editBusyRef.current) return;
    const input = editValueRef.current.trim();
    const name = edit.kind === "create-file" ? noteName(input) : input;
    if (!name || /[\\/]/.test(name)) { setEditError(label(localeRef.current, "md.invalidName")); return; }
    if (edit.kind === "rename" && edit.type === "file" && /\.md$/i.test(name) !== /\.md$/i.test(edit.name)) {
      setEditError(label(localeRef.current, "md.renameNoteType"));
      return;
    }
    if (edit.kind === "rename" && name === edit.name) { clearTreeEdit(); return; }
    editBusyRef.current = true;
    setEditBusy(true);
    setEditError(null);
    const locale = localeRef.current;
    const fallbackKey = edit.kind === "rename" ? "md.renameFailed" : "md.createFailed";
    const root = rootDirRef.current;
    try {
      if (edit.kind === "rename") {
        const data = await fileRequest<{ to: string }>("/api/rename", { root, path: edit.path, name });
        if (rootDirRef.current !== root) return;
        const fromRel = edit.path;
        const toRel = typeof data.to === "string" && data.to
          ? data.to
          : fromRel.includes("/") ? `${fromRel.slice(0, fromRel.lastIndexOf("/"))}/${name}` : name;
        clearTreeEdit();
        if (edit.type === "dir") {
          setExpanded((prev) => {
            let changed = false;
            const next = new Set<string>();
            for (const path of prev) {
              if (path === fromRel) { next.add(toRel); changed = true; }
              else if (path.startsWith(`${fromRel}/`)) { next.add(`${toRel}${path.slice(fromRel.length)}`); changed = true; }
              else next.add(path);
            }
            if (changed) saveExpanded(next);
            return changed ? next : prev;
          });
        }
        applyRenameToTabs(edit.type, fromRel, toRel);
        await loadTree();
        const activeTab = tabsRef.current.find((tab) => tab.key === activeKeyRef.current);
        if (activeTab && folderOpenRef.current) {
          const rel = relativeToRoot(activeTab.abs, rootDirRef.current);
          if (rel) writeStored("pi-md:last-file", rel);
        }
        return;
      }

      const rel = edit.parent ? `${edit.parent}/${name}` : name;
      const data = await fileRequest<{ path: string }>(edit.kind === "create-dir" ? "/api/mkdir" : "/api/create", { root, path: rel });
      if (rootDirRef.current !== root) return;
      const createdRel = typeof data.path === "string" && data.path ? data.path : rel;
      clearTreeEdit();
      if (edit.kind === "create-dir") {
        expandDir(createdRel);
        await loadTree();
      } else {
        expandDir(createdRel.slice(0, Math.max(0, createdRel.lastIndexOf("/"))));
        setDrawerOpen(false);
        openRelative(createdRel);
        focusNewNote.current = pathKey(joinFilePath(root, createdRel));
        setTemporaryMode("split");
        void loadTree();
      }
    } catch (cause) {
      if (rootDirRef.current === root) setEditError(actionError(locale, cause, fallbackKey));
    } finally {
      editBusyRef.current = false;
      setEditBusy(false);
    }
  }, [applyRenameToTabs, clearTreeEdit, expandDir, loadTree, openRelative]);

  // Anchor the actual localized menu within the viewport, including long labels.
  useLayoutEffect(() => {
    const menu = ctxMenuRef.current;
    if (!menu || !ctxMenu) return;
    menu.style.left = `${Math.max(4, Math.min(ctxMenu.x, window.innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(ctxMenu.y, window.innerHeight - menu.offsetHeight - 4))}px`;
    menu.querySelector("button")?.focus({ preventScroll: true });
  }, [ctxMenu]);

  // Dismiss the context menu on outside click, Escape, scrolling or window blur.
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onScroll = (event: Event) => { if (event.target !== ctxMenuRef.current) close(); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Tab") {
        close();
        menuOrigin.current?.focus({ preventScroll: true });
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const buttons = Array.from(ctxMenuRef.current?.querySelectorAll("button") ?? []);
      if (!buttons.length) return;
      event.preventDefault();
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!ctxMenuRef.current?.contains(event.target as Node)) close();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [ctxMenu]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      const create = creationShortcut(event);
      if (!create && (event.shiftKey || event.key.toLowerCase() !== "s")) return;
      event.preventDefault();
      // The file switcher is non-modal. Ctrl+S still targets the active note,
      // never the background row under the pointer or keyboard focus.
      if (document.querySelector('dialog[open], [role="dialog"]:not(.md-tab-list), [role="alertdialog"]')) return;
      if (create && document.querySelector(".md-tab-list")) return;
      const tab = tabsRef.current.find(item => item.key === activeKeyRef.current);
      if (create) {
        const root = rootDirRef.current;
        if (event.repeat || !folderOpenRef.current || !root || editBusyRef.current) return;
        const rel = tab && relativeToRoot(tab.abs, root);
        startCreate(create, rel?.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
      } else if (tab && editableNote(tab.file)) {
        void saveTab(tab.key);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [saveTab, startCreate]);

  const anyDirty = tabs.some(tabIsDirty);

  // Guard against closing the window with unsaved edits in any tab.
  useEffect(() => {
    if (!anyDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [anyDirty]);

  /** A local link inside a document: absolute path -> a tab in this app. */
  const openAbsolute = useCallback((absTarget: string) => {
    const norm = trimTrailingSlash(absTarget);
    if (!norm) return;
    if (folderOpenRef.current) {
      const rel = relativeToRoot(norm, rootDirRef.current);
      if (rel !== null) {
        if (!rel || dirsRef.current.has(rel)) return;
        expandAncestors(rel);
        openAbs(norm);
        return;
      }
    }
    openAbs(norm);
  }, [expandAncestors, openAbs]);

  /** Close the folder section: untouched tabs inside it are closed; edited ones stay as standalone files. */
  const closeFolder = useCallback(() => {
    const root = rootDirRef.current;
    const prev = tabsRef.current;
    const removedKeys = new Set<string>();
    if (root) {
      for (const tab of prev) {
        if (relativeToRoot(tab.abs, root) && !tabIsDirty(tab)) removedKeys.add(tab.key);
      }
    }
    if (removedKeys.size > 0) {
      const next = prev.filter((tab) => !removedKeys.has(tab.key));
      commitTabs(() => next);
      const active = activeKeyRef.current;
      if (active && removedKeys.has(active)) {
        const start = prev.findIndex((tab) => tab.key === active);
        const pick = prev.slice(start + 1).find((tab) => !removedKeys.has(tab.key))
          ?? prev.slice(0, start).reverse().find((tab) => !removedKeys.has(tab.key))
          ?? null;
        setActiveKey(pick?.key ?? null);
      }
    }
    folderOpenRef.current = false;
    treeRequest.current++;
    setFolderOpenState(false);
    setPanel("files");
    setTree([]);
    setTreeLoading(false);
    setTreeError(null);
    setFilter("");
    setCtxMenu(null);
    clearTreeEdit();
  }, [clearTreeEdit, commitTabs, setActiveKey]);

  /** Show the folder section and merge any open tabs that live inside the new root. */
  const refreshFolder = useCallback(async (onReconnect = false) => {
    const seq = ++infoRequest.current;
    try {
      const next = await fileRequest<RootInfo>("/api/info");
      if (seq !== infoRequest.current) return;
      if (onReconnect && rootOfInfo(next) === rootDirRef.current) return;
      applyInfo(next);
    } catch { return; }
    folderOpenRef.current = true;
    setFolderOpenState(true);
    setTreeLoading(true);
    const entries = await loadTree();
    if (seq !== infoRequest.current) return;
    const root = rootDirRef.current;
    const active = tabsRef.current.find((tab) => tab.key === activeKeyRef.current) ?? null;
    if (active) {
      const rel = root ? relativeToRoot(active.abs, root) : null;
      if (rel) {
        expandAncestors(rel);
        writeStored("pi-md:last-file", rel);
      }
      return;
    }
    const pick = pickDefaultFile(collectFiles(entries));
    if (pick) {
      expandAncestors(pick);
      openRelative(pick);
    }
  }, [applyInfo, expandAncestors, loadTree, openRelative]);

  // Events pushed by the desktop shell (picked files, opened folders, drag-drop).
  const hostHandlerRef = useRef<(event: HostEvent) => void>(() => {});
  hostHandlerRef.current = (event) => {
    if (!event || typeof event !== "object") return;
    if (event.type === "openFiles") {
      const paths = Array.isArray(event.paths) ? event.paths : [];
      if (paths.length) { setDrawerOpen(false); setFilter(""); }
      for (const path of paths) {
        if (typeof path === "string" && path) openAbs(normalizeFilePathSlashes(path));
      }
    } else if (event.type === "openFolder") {
      setFilter("");
      setPanel("files");
      void refreshFolder();
    }
  };
  useEffect(() => {
    const hostWindow = window as unknown as { __PI_MD_HOST_EVENT__?: (event: HostEvent) => void };
    const handler = (event: HostEvent) => hostHandlerRef.current(event);
    hostWindow.__PI_MD_HOST_EVENT__ = handler;
    return () => {
      if (hostWindow.__PI_MD_HOST_EVENT__ === handler) delete hostWindow.__PI_MD_HOST_EVENT__;
    };
  }, []);

  // First paint: root info, tree (folder mode only), and the file to open.
  useEffect(() => {
    let cancelled = false;
    const seq = ++infoRequest.current;
    void (async () => {
      try {
        const data = await fileRequest<RootInfo>("/api/info");
        if (!cancelled && seq === infoRequest.current) applyInfo(data);
      } catch { /* header falls back to the app name */ }
      if (cancelled || seq !== infoRequest.current) return;

      const params = new URLSearchParams(window.location.search);
      if (!folderOpenRef.current) {
        const requested = params.get("file");
        try { window.history.replaceState(null, "", window.location.pathname); } catch { /* ignore */ }
        setTreeLoading(false);
        const root = rootDirRef.current;
        if (root && requested) openAbs(joinFilePath(root, requested));
        return;
      }

      const entries = await loadTree();
      if (cancelled || seq !== infoRequest.current) return;
      const files = collectFiles(entries);
      const stored = readStored("pi-md:last-file");
      // A desktop shell or "open file" launch asks for one specific file: /?file=<rel path>.
      const requested = params.get("file");
      if (requested) {
        try { window.history.replaceState(null, "", window.location.pathname); } catch { /* ignore */ }
      }
      let pick: string | null = null;
      if (requested && files.some((item) => item.path === requested)) pick = requested;
      else if (stored && files.some((item) => item.path === stored)) pick = stored;
      else pick = pickDefaultFile(files);
      if (pick) { expandAncestors(pick); openRelative(pick); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live refresh: the server watches the root; a change re-reads the tree and every open tab.
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const source = new EventSource("/api/watch");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (folderOpenRef.current) void loadTree();
        for (const tab of tabsRef.current) {
          if (tab.file) void loadTab(tab.key, tab.abs, { silent: true });
        }
      }, 250);
    };
    // A browser root switch closes the old stream; revalidate metadata and
    // reconcile missed disk events when EventSource reconnects.
    let connected = false;
    source.onerror = () => setWatching(false);
    source.onopen = () => {
      setWatching(true);
      if (connected) {
        if (!isDesktop) void refreshFolder(true);
        onChange();
      }
      connected = true;
    };
    source.addEventListener("change", onChange);
    return () => {
      if (timer) clearTimeout(timer);
      source.onopen = source.onerror = null;
      source.close();
    };
  }, [loadTree, loadTab, isDesktop, refreshFolder]);

  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || settingsOpen || deleteTarget || recovery || treeEdit
        || document.querySelector('[role="dialog"]')) return;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "f" && folderOpen) {
        event.preventDefault();
        setSidebarOpen(true);
        setPanel("search");
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".md-body-search input")?.focus());
      } else if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
        event.preventDefault();
        if (event.key === "ArrowLeft") reading.back(); else reading.forward();
      }
    }
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [reading, folderOpen, settingsOpen, deleteTarget, recovery, treeEdit, setSidebarOpen]);

  const readOnlyHint = label(locale, readOnlyMessage(file));
  const watchable = typeof EventSource !== "undefined" && !!file && !!relativeToRoot(file.abs, rootDir);
  const watchHint = label(locale, !watchable ? "md.unwatched" : watching ? "md.watching" : "md.reconnecting");
  const countLines = file?.content != null && (file.kind === "markdown" || file.kind === "text");
  const lineCount = useMemo(() => {
    if (!countLines) return null;
    return typeof currentText === "string" ? lineBreaks(currentText) + 1 : currentText.lines;
  }, [countLines, currentText]);

  const activeRelPath = folderOpen && activeTab ? relativeToRoot(activeTab.abs, rootDir) : null;
  const activeRootDir = !activeTab
    ? rootDir
    : folderOpen && activeRelPath
      ? rootDir
      : getFileDirectory(activeTab.abs);

  const dirPart = (() => {
    if (!activeTab || !folderOpen) return "";
    const rel = relativeToRoot(activeTab.abs, rootDir);
    if (rel) return rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    return getFileDirectory(activeTab.abs);
  })();

  // Tabs inside the open folder are represented by their row in the file tree;
  // the "open files" section only lists tabs from outside the folder.
  const treeOpenFiles: Record<string, TabStatus> = Object.create(null);
  if (folderOpen) {
    for (const tab of tabs) {
      const rel = relativeToRoot(tab.abs, rootDir);
      if (rel && tab.conflict?.disk !== null) treeOpenFiles[rel] = tabStatus(tab);
    }
  }
  const filterQuery = filter.trim().toLowerCase();
  const openFileItems: OpenFileItem[] = tabs
    .filter((tab) => tab.conflict?.disk === null || !(folderOpen && relativeToRoot(tab.abs, rootDir)))
    .map((tab) => ({
      key: tab.key,
      name: tab.file?.name ?? getFileName(tab.abs),
      abs: tab.abs,
      ...tabStatus(tab),
    }))
    .filter(item => item.name.toLowerCase().includes(filterQuery));
  const closeTreeFile = useCallback((rel: string) => closeTab(pathKey(joinFilePath(rootDir, rel))), [rootDir, closeTab]);
  const saveTreeFile = useCallback((rel: string) => void saveTab(pathKey(joinFilePath(rootDir, rel))), [rootDir, saveTab]);
  const openTreeFile = useCallback((path: string) => { setDrawerOpen(false); openRelative(path); }, [openRelative]);
  const createAtRoot = useCallback((kind: "create-file" | "create-dir") => startCreate(kind, ""), [startCreate]);
  const treeLabels = useMemo(() => ({
    loading: t("files.loading"),
    emptyFolder: label(locale, "md.emptyFolder"),
    noMatches: label(locale, "md.noMatches"),
  }), [locale, t]);

  async function showRecovery() {
    const root = rootDirRef.current;
    const records = await listDrafts(root).catch(() => { setDraftFailed(true); return []; });
    if (root !== rootDirRef.current) return;
    const open = new Set(tabsRef.current.map(tab => tab.id));
    setRecovery({ root, drafts: records.filter(item => !open.has(item.key)) });
  }

  async function openDraft(key: string) {
    const record = recovery?.drafts.find(item => item.key === key);
    if (!record || rootDirRef.current !== record.root || !relativeToRoot(record.abs, record.root)) return;
    const tabKey = pathKey(record.abs);
    let file: FilePayload | null = null;
    try {
      file = await fileRequest<FilePayload>(`/api/file?path=${encodeURIComponent(record.abs)}`);
    } catch (error) {
      if (!(error instanceof FileApiError && error.status === 404)) {
        setSaveNotice(label(locale, "md.loadFailed"));
        return;
      }
    }
    if (rootDirRef.current !== record.root) return;
    const existing = tabsRef.current.find(tab => tab.key === tabKey);
    if (existing && (tabIsDirty(existing) || existing.saving)) {
      setSaveNotice(label(locale, "md.draftBusy"));
      return;
    }
    const tab = recoveredTab({ id: record.key, key: tabKey, abs: record.abs, root: record.root,
      file, draft: null, loading: false, error: null }, record);
    if (tab.draft === null) void discardDraft(record.key).catch(() => setDraftFailed(true));
    commitTabs(prev => [...prev.filter(item => item.key !== tabKey), tab]);
    activateTab(tabKey);
    setTemporaryMode("source");
  }

  function discardAndReload(tab: OpenTab) {
    const disk = tab.conflict?.disk;
    if (!disk) { closeTab(tab.key); return; }
    updateTab(tab.key, item => ({ ...item, draft: null, assets: undefined, conflict: undefined, file: disk }));
    void loadTab(tab.key, tab.abs, { silent: true });
  }

  async function saveCopy(tab: OpenTab, name: string) {
    const root = rootDirRef.current;
    if (tab.draft === null) return;
    const content = documentString(tab.draft);
    const payload = await assetPayload(content, tab.assets);
    if (payload.assets && (root !== tab.root || !folderOpenRef.current)) throw new Error(label(locale, "md.assetFolder"));
    const result = await fileRequest<{ path: string }>("/api/save-as", {
      ...payload,
      root, path: tab.abs, name, content,
    });
    if (root !== rootDirRef.current) return;
    const current = tabsRef.current.find(item => item.id === tab.id);
    if (current?.draft === tab.draft && current?.conflict) discardAndReload(current);
    void loadTree();
    openRelative(result.path);
  }

  type MenuEntry = { key: string; text: string; shortcut?: string; danger?: boolean; run: () => void } | "sep";
  const menuEntries: MenuEntry[] = [];
  if (ctxMenu) {
    const target = ctxMenu.target;
    const newFile = (parent: string): MenuEntry => ({
      key: "new-file", shortcut: "Ctrl+N",
      text: label(locale, "md.menuNewFile"),
      run: () => startCreate("create-file", parent),
    });
    const newDir = (parent: string): MenuEntry => ({
      key: "new-dir", shortcut: "Ctrl+Shift+N",
      text: label(locale, "md.menuNewFolder"),
      run: () => startCreate("create-dir", parent),
    });
    const rename = (): MenuEntry => ({
      key: "rename",
      text: label(locale, "md.menuRename"),
      run: () => startRename(target),
    });
    const remove = (): MenuEntry => ({
      key: "delete",
      text: label(locale, "md.menuDelete"),
      danger: true,
      run: () => requestDelete(target),
    });
    if (target.type !== "root") {
      if (target.type === "dir") menuEntries.push(newFile(target.path), newDir(target.path), "sep");
      const notify = (key: string) => {
        if (rootDir === rootDirRef.current) setMenuNotice({ key });
      };
      const copy = (path: string) => void copyText(path).then(() => notify("md.copied"), () => notify("md.copyFailed"));
      menuEntries.push(
        { key: "copy-path", text: label(locale, "md.copyPath"), run: () => copy(absoluteClipboardPath(rootDir, target.path)) },
        { key: "copy-relative", text: label(locale, "md.copyRelativePath"), run: () => copy(target.path) },
      );
      if (isDesktop && reveal) menuEntries.push({
        key: "reveal", text: label(locale, "md.reveal"),
        run: () => void reveal(rootDir, target.path).catch(() => false).then(ok => { if (!ok) notify("md.revealFailed"); }),
      });
      menuEntries.push("sep", rename(), "sep", remove());
    } else {
      menuEntries.push(newFile(""), newDir(""));
      if (!target.blank) {
        menuEntries.push("sep", {
          key: "close-folder",
          text: label(locale, "md.closeFolder"),
          danger: true,
          run: closeFolder,
        });
      }
    }
  }
  const deleteDirty = deleteTarget
    ? tabs.some((tab) => {
      if (!tabIsDirty(tab)) return false;
      const rel = relativeToRoot(tab.abs, rootDir);
      if (!rel) return false;
      return rel === deleteTarget.path
        || (deleteTarget.type === "dir" && rel.startsWith(`${deleteTarget.path}/`));
    })
    : false;
  const editLocation = (() => {
    if (!treeEdit) return "";
    const rootName = info?.name ?? "";
    let parent = "";
    if (treeEdit.kind === "rename") {
      parent = treeEdit.path.includes("/") ? treeEdit.path.slice(0, treeEdit.path.lastIndexOf("/")) : "";
    } else {
      parent = treeEdit.parent;
    }
    if (!parent) return rootName;
    return rootName ? `${rootName} / ${parent}` : parent;
  })();

  const resizeSidebar = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = sidebar.current?.getBoundingClientRect().width ?? sidebarWidth ?? defaultSidebarWidth();
    let next = startWidth;
    handle.setPointerCapture(event.pointerId);
    document.documentElement.classList.add("is-resizing-sidebar");
    const move = (moveEvent: PointerEvent) => {
      next = clampSidebarWidth(startWidth + moveEvent.clientX - startX);
      setSidebarWidth(next);
    };
    const done = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", done);
      handle.removeEventListener("pointercancel", done);
      document.documentElement.classList.remove("is-resizing-sidebar");
      writeStored("pi-md:sidebar-width", String(next));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", done);
    handle.addEventListener("pointercancel", done);
  }, [sidebarWidth]);

  function resetSidebarWidth() {
    setSidebarWidth(null);
    try { window.localStorage.removeItem("pi-md:sidebar-width"); } catch { /* storage unavailable */ }
  }

  function browseFiles() {
    setPanel("filter");
    setSidebarOpen(true);
    requestAnimationFrame(() => filterInput.current?.focus());
  }

  function closeSearch() {
    setPanel("files");
    setFilter("");
    requestAnimationFrame(() => searchButton.current?.focus());
  }

  return (
    <div className="md-app" style={sidebarWidth != null && !narrow ? ({ "--md-sidebar-width": `${sidebarWidth}px` } as CSSProperties) : undefined}>
      {drawerOpen && <div className="md-drawer-shade" aria-hidden="true" onClick={() => setDrawerOpen(false)} />}
      <aside id="md-sidebar" ref={sidebar} aria-label={label(locale, "md.files")}
        className={`md-sidebar${sidebarOpen ? "" : " is-hidden"}${drawerOpen ? " is-drawer" : ""}`}
        onKeyDown={event => {
          if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 || ctxMenu) return;
          if (panel === "filter") {
            event.preventDefault();
            closeSearch();
          } else if (drawerOpen) {
            event.preventDefault();
            setDrawerOpen(false);
          }
        }}>
        {panel === "files" && <div className="md-sidebar-header">
          <span className="md-files-title">{label(locale, "md.files")}</span>
          <button type="button" ref={searchButton} className="md-icon-btn" onClick={browseFiles}
            title={label(locale, "md.searchFiles")} aria-label={label(locale, "md.searchFiles")}>
            <WorkspaceIcon name="search" />
          </button>
          {isDesktop && <OpenActions compact locale={locale} />}
          <button
            type="button"
            className="md-icon-btn"
            onClick={() => { if (folderOpen) void loadTree(); }}
            title={label(locale, "md.refreshFiles")}
            aria-label={label(locale, "md.refreshFiles")}
            disabled={!folderOpen}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
          </button>
          <button
            type="button"
            className="md-icon-btn"
            onClick={() => setSettingsOpen(true)}
            title={label(locale, "md.settings")}
            aria-label={label(locale, "md.settings")}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          {drawerOpen && <button
            type="button"
            className="md-icon-btn"
            onClick={() => setDrawerOpen(false)}
            title={label(locale, "md.hidePanel")}
            aria-label={label(locale, "md.hidePanel")}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          </button>}
        </div>}
        {panel === "search" && folderOpen ? (
          <SearchPanel root={rootDir} initialQuery={filter.trim()} locale={locale} revision={revision} onToggle={browseFiles} onClose={closeSearch}
            onSelect={(path, line, query) => {
              if (rootDirRef.current !== rootDir) return;
              setDrawerOpen(false);
              reading.jump(joinFilePath(rootDir, path), line, query);
            }} />
        ) : <>
        {panel === "filter" && (
          <SearchField locale={locale} onClose={closeSearch} onToggle={folderOpen ? () => setPanel("search") : undefined}>
            <input
              ref={filterInput}
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Escape" && filter) {
                  event.preventDefault();
                  setFilter("");
                } else if (event.key === "ArrowDown" || (event.key === "Enter" && filter.trim())) {
                  const first = sidebar.current?.querySelector<HTMLButtonElement>(".md-file-link");
                  if (!first) return;
                  event.preventDefault();
                  if (event.key === "Enter") first.click(); else first.focus();
                }
              }}
              placeholder={label(locale, "md.searchPlaceholder")}
              aria-label={label(locale, "md.searchPlaceholder")}
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
            />
          </SearchField>
        )}
        <div className="md-tree-scroll" onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          if (!(event.target instanceof HTMLButtonElement) || !event.target.matches(".md-tree-link")) return;
          const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".md-tree-link"));
          const index = rows.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1);
          event.preventDefault();
          if (index < 0) (filterInput.current ?? searchButton.current)?.focus(); else rows[index]?.focus();
        }}>
          {!folderOpen && filterQuery && !openFileItems.length && (
            <p className="md-tree-note" role="status">{label(locale, "md.noMatches")}</p>
          )}
          {openFileItems.length > 0 && (
            <OpenFiles
              files={openFileItems}
              activeKey={activeKey}
              onActivate={key => { setDrawerOpen(false); activateTab(key); }}
              onClose={closeTab}
              onSave={(key) => void saveTab(key)}
              locale={locale}
            />
          )}
          {folderOpen && (
            <section
              className="md-side-section md-folder-section" aria-label={label(locale, "md.folderSection")}
              onContextMenu={(event) => {
                event.preventDefault();
                openTreeMenu({ type: "root", blank: true }, event.clientX, event.clientY);
              }}
            >
              <SidebarTree
                entries={tree}
                expanded={expanded}
                onToggle={toggleFolder}
                activePath={activeRelPath || null}
                onOpen={openTreeFile}
                rootName={info?.name ?? ""}
                openFiles={treeOpenFiles}
                onClose={closeTreeFile}
                onSave={saveTreeFile}
                onRowContextMenu={openTreeMenu}
                onCreateRoot={rootDir ? createAtRoot : undefined}
                filter={filter}
                loading={treeLoading}
                error={treeError}
                locale={locale}
                labels={treeLabels}
              />
            </section>
          )}
        </div>
        </>}
      </aside>

      {sidebarOpen && !narrow && (
        <div
          className="md-sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("layout.resizeSidebar")}
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={clampSidebarWidth(Number.MAX_SAFE_INTEGER)}
          aria-valuenow={Math.round(sidebarWidth ?? defaultSidebarWidth())}
          title={`${t("layout.resizeSidebar")} · ${label(locale, "md.resizeHint")}`}
          tabIndex={0}
          onPointerDown={resizeSidebar}
          onDoubleClick={resetSidebarWidth}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 48 : 16;
            const current = sidebarWidth ?? defaultSidebarWidth();
            let target: number | null = null;
            if (event.key === "ArrowLeft") target = current - step;
            else if (event.key === "ArrowRight") target = current + step;
            else if (event.key === "Home") target = SIDEBAR_MIN;
            else if (event.key === "End") target = clampSidebarWidth(Number.MAX_SAFE_INTEGER);
            if (target === null) return;
            event.preventDefault();
            const width = clampSidebarWidth(target);
            setSidebarWidth(width);
            writeStored("pi-md:sidebar-width", String(width));
          }}
        />
      )}

      <main className="md-main" inert={drawerOpen}>
        <header className="md-topbar">
          <button ref={sidebarToggle} aria-controls="md-sidebar" aria-expanded={sidebarOpen}
            type="button"
            className="md-icon-btn"
            onClick={() => setSidebarOpen((value) => !value)}
            title={sidebarOpen ? label(locale, "md.hidePanel") : label(locale, "md.showPanel")}
            aria-label={sidebarOpen ? label(locale, "md.hidePanel") : label(locale, "md.showPanel")}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          </button>
          <FileSwitcher tabs={tabs} activeKey={activeKey} locale={locale} onActivate={activateTab} onSave={saveTab} onClose={closeTab} />
          <div className="md-topbar-path">
            {file && activeTab ? (
              <>
                <NoteTitle tab={activeTab} locale={locale} />
                {!editable && <span className="md-readonly-label" title={readOnlyHint}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <rect x="4" y="10" width="16" height="11" rx="2" /><path d="M7 10V7a5 5 0 0 1 10 0v3M12 14v3" />
                  </svg>
                  <span>{label(locale, "md.readOnly")}</span>
                </span>}
                {dirPart && <span className="md-topbar-dir" title={dirPart}>{dirPart}</span>}
              </>
            ) : (
              <strong>Pi Web MarkDown</strong>
            )}
          </div>
          {file && (
            <span className="md-topbar-meta">
              {file.language}
              {lineCount != null ? ` · ${lineCount} ${label(locale, "md.lines")}` : ""}
              {` · ${formatSize(file.size)}`}
            </span>
          )}
          {file && <span className={`md-watch-dot${watchable && watching ? " is-live" : ""}`}
            role="img" aria-label={watchHint} title={watchHint} />}
          <div className="md-topbar-tools">
            <button type="button" className="md-icon-btn md-recovery-button" onClick={() => void showRecovery()} disabled={!rootDir}
              title={label(locale, "md.recovery")} aria-label={label(locale, "md.recovery")}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5M12 7v5l3 2" />
              </svg>
            </button>
            {activeTab && file && <NoteActions key={activeTab.id} locale={locale} tab={activeTab} mode={viewMode}
              viewerRef={viewerRef} previewLabel={t("i18n.preview")} getHeadings={reading.getHeadings}
              onJump={line => reading.jump(activeTab.abs, line)}
              wrapLines={wrapLines} onWrap={() => updateTab(activeTab.key, tab => ({ ...tab, wrapLines: !wrapLines }))}
              onMode={item => {
                if (lineCount != null) reading.prepareModeChange(item, lineCount);
                setTemporaryMode(null);
                setMode(item);
              }} />}
          </div>
        </header>
        {draftFailed && <div className="md-save-status" role="alert">{label(locale, "md.draftFailed")}</div>}
        {saveNotice && <div className="md-save-status" role="status">{saveNotice}</div>}
        {activeTab?.saveFeedback?.saved === false && !activeTab.conflict && (
          <div className="md-save-status" role="alert">{activeTab.saveFeedback.message}</div>
        )}
        {activeTab?.conflict && activeTab.draft !== null && (
          <ConflictBar key={activeTab.id} locale={locale} draft={activeTab.draft}
            readOnly={!editable && (activeTab.conflict.disk !== null || !/\.md$/i.test(activeTab.abs))}
            disk={activeTab.conflict.disk === null ? null : activeTab.conflict.disk.content ?? ""}
            onReload={() => discardAndReload(activeTab)} onSaveAs={name => saveCopy(activeTab, name)} />
        )}

        <div className="md-viewer chat-content" ref={viewerRef}
          onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
          onDrop={event => { if (event.dataTransfer.files.length) event.preventDefault(); }}>
          {activeTab ? (
            file ? (
              <Viewer
                key={activeTab.id}
                documentId={activeTab.id}
                assets={activeTab.assets}
                allowAssets={editable && !!activeRelPath && (activeTab.root === rootDir || !activeTab.assets?.length)}
                onAssetError={key => setSaveNotice(label(locale, key))}
                file={file}
                mode={viewMode}
                wrapLines={wrapLines}
                content={currentText}
                editable={editable}
                rootDir={activeRootDir}
                onOpenFile={openAbsolute}
                onChange={(value, assets) => {
                  if (!editable) return;
                  updateTab(activeTab.key, tab => tab.id !== activeTab.id || !editableNote(tab.file) ? tab : editTab(assets ? { ...tab, assets, root: rootDir } : tab, value));
                  setSaveNotice(null);
                }}
                locale={locale}
              />
            ) : activeTab.error ? (
              <div className="md-message is-error" role="alert">{activeTab.error}</div>
            ) : (
              <div className="md-message">{t("i18n.loading")}</div>
            )
          ) : treeLoading ? (
            <div className="md-message" role="status">{t("i18n.loading")}</div>
          ) : (
            <EmptyWorkspace locale={locale} desktop={isDesktop}
              onCreate={folderOpen && rootDir ? () => startCreate("create-file", "") : undefined}
              onBrowse={folderOpen && (tree.length || treeError) ? browseFiles : undefined} />
          )}
        </div>
      </main>

      {recovery && <RecoveryDialog locale={locale} root={recovery.root} drafts={recovery.drafts}
        onOpenDraft={key => void openDraft(key)}
        onDiscardDraft={key => {
          void discardDraft(key).then(() => setRecovery(prev => prev && ({ ...prev, drafts: prev.drafts.filter(item => item.key !== key) })))
            .catch(() => setDraftFailed(true));
        }}
        onRestored={(path, isDir) => {
          if (rootDirRef.current !== recovery.root) return;
          void loadTree();
          if (isDir) expandDir(path);
          else openRelative(path);
        }}
        onClose={() => setRecovery(null)} />}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
      {treeEdit && (
        <EntryDialog
          edit={treeEdit}
          location={editLocation}
          value={editValue}
          busy={editBusy}
          error={editError}
          locale={locale}
          onChange={(value) => {
            editValueRef.current = value;
            setEditValue(value);
            if (editError) setEditError(null);
          }}
          onSubmit={() => void commitTreeEdit()}
          onCancel={clearTreeEdit}
        />
      )}
      {deleteTarget && (
        <DeleteDialog
          target={deleteTarget}
          dirty={deleteDirty}
          busy={deleteBusy}
          error={deleteError}
          locale={locale}
          onCancel={() => { if (!deleteBusy) { setDeleteTarget(null); setDeleteError(null); } }}
          onConfirm={() => void confirmDelete()}
        />
      )}
      {menuNotice && <div className="md-menu-notice" role="status">{label(locale, menuNotice.key)}</div>}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          className="md-ctx-menu"
          role="menu"
          onContextMenu={(event) => event.preventDefault()}
        >
          {menuEntries.map((entry, index) => (
            entry === "sep" ? (
              <div key={`sep-${index}`} className="md-ctx-sep" role="separator" />
            ) : (
              <button
                key={entry.key}
                type="button"
                role="menuitem"
                className={`md-ctx-item${entry.danger ? " is-danger" : ""}`}
                onClick={() => {
                  setCtxMenu(null);
                  entry.run();
                }}
              >
                {entry.text}
                {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
              </button>
            )
          ))}
        </div>
      )}
    </div>
  );
}
