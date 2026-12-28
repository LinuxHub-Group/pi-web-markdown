import { useCallback, useRef, useState } from "react";
import type { FilePayload } from "@/types";
import { label } from "@/lib/ui-labels";
import { FileApiError, fileRequest } from "@/lib/file-api";
import { discardDraft, storeDraft } from "@/lib/drafts";
import { assetPayload } from "@/lib/attachments";
import { canSaveTab, observeFile, savedTab, snapshot, type OpenTab, type SavedFile } from "@/lib/documents";

export function useDocuments(localeRef: { current: string }, folderOpen: { current: boolean }, rootDir: { current: string }) {
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const tabsRef = useRef<OpenTab[]>([]);
  const reads = useRef(new Map<string, symbol>());
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [draftFailed, setDraftFailed] = useState(false);

  const commitTabs = useCallback((updater: (prev: OpenTab[]) => OpenTab[]) => {
    const previous = tabsRef.current;
    const next = updater(previous);
    const before = new Map(previous.map(tab => [tab.id, tab]));
    for (const tab of next) {
      const prev = before.get(tab.id);
      before.delete(tab.id);
      if (prev === tab) continue;
      if (prev && tab.abs !== prev.abs) reads.current.delete(prev.id);
      if (tab.draft === null) {
        if (prev?.draft != null) void discardDraft(tab.id).catch(() => setDraftFailed(true));
      } else if (tab.draft !== prev?.draft || tab.abs !== prev.abs || tab.file?.version !== prev.file?.version
        || tab.root !== prev.root || tab.assets !== prev.assets) {
        const record = snapshot(tab);
        if (record) void storeDraft(record).catch(() => setDraftFailed(true));
        else setDraftFailed(true);
      }
    }
    for (const removed of before.values()) {
      reads.current.delete(removed.id);
      if (removed.draft !== null) void discardDraft(removed.id).catch(() => setDraftFailed(true));
    }
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const updateTab = useCallback((key: string, updater: (tab: OpenTab) => OpenTab) => {
    commitTabs(prev => prev.map(tab => tab.key === key ? updater(tab) : tab));
  }, [commitTabs]);

  const loadTab = useCallback(async (key: string, abs: string, opts?: { silent?: boolean }) => {
    const current = tabsRef.current.find(tab => tab.key === key);
    if (!current || current.saving) return;
    const token = Symbol();
    reads.current.set(current.id, token);
    if (!opts?.silent) updateTab(key, tab => ({ ...tab, loading: true, error: null }));
    try {
      const file = await fileRequest<FilePayload>(`/api/file?path=${encodeURIComponent(abs)}`);
      if (reads.current.get(current.id) !== token) return;
      updateTab(key, tab => observeFile(tab, file));
    } catch (cause) {
      if (reads.current.get(current.id) !== token) return;
      const gone = cause instanceof FileApiError && cause.status === 404;
      const message = gone ? label(localeRef.current, "md.fileGone")
        : `${label(localeRef.current, "md.loadFailed")}: ${(cause as Error).message}`;
      updateTab(key, tab => gone ? observeFile(tab, null, message) : { ...tab, loading: false, error: message });
    }
  }, [localeRef, updateTab]);

  const saveTab = useCallback(async (key: string) => {
    const tab = tabsRef.current.find(item => item.key === key);
    if (!tab?.file || tab.draft === null || !canSaveTab(tab)) return;
    const { abs, version } = tab.file;
    const text = tab.draft;
    reads.current.delete(tab.id);
    updateTab(key, item => ({ ...item, saving: true, saveFeedback: undefined }));
    setSaveNotice(null);
    // Resolve by document identity, not path: it may have moved or closed.
    const find = () => tabsRef.current.find(item => item.id === tab.id);
    try {
      const payload = await assetPayload(text, tab.assets);
      if (!find()) return;
      if (payload.assets && (!folderOpen.current || tab.root !== rootDir.current)) {
        throw new FileApiError(409, "root_changed", "Folder changed");
      }
      const data = await fileRequest<SavedFile>("/api/file", { path: abs, version, content: text,
        ...(payload.assets ? { root: tab.root, ...payload } : {}) });
      if (!data.version) throw new Error("Missing file version");
      const current = find();
      if (!current) return;
      const saved = savedTab(current, text, data);
      updateTab(current.key, () => saved);
      // Keep feedback on the submitted tab, not whichever tab is active later.
      // A newer save or more typing supersedes this exact acknowledgement.
      if (saved.saveFeedback) window.setTimeout(() => {
        const target = find();
        if (target && target.saveFeedback === saved.saveFeedback) {
          updateTab(target.key, item => ({ ...item, saveFeedback: undefined }));
        }
      }, 1800);
    } catch (cause) {
      const current = find();
      if (!current) return;
      const conflict = cause instanceof FileApiError && (cause.code === "conflict" || cause.status === 404);
      const message = cause instanceof FileApiError && cause.code === "root_changed"
        ? label(localeRef.current, "md.assetFolder")
        : `${label(localeRef.current, "md.saveFailed")}: ${(cause as Error).message}`;
      updateTab(current.key, item => ({ ...item, saving: false, conflict: conflict ? { disk: null } : undefined,
        saveFeedback: conflict ? undefined : { saved: false, message } }));
    } finally {
      // Cover notifications missed while writing, including writes by other processes.
      const current = find();
      if (current) void loadTab(current.key, current.abs, { silent: true });
    }
  }, [loadTab, localeRef, folderOpen, rootDir, updateTab]);

  return { tabs, tabsRef, commitTabs, updateTab, loadTab, saveTab, saveNotice, setSaveNotice, draftFailed, setDraftFailed };
}
