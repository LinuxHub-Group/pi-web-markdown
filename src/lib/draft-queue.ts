import { snapshot, type OpenTab } from "./documents.ts";
import { discardDraft, storeDraft } from "./drafts.ts";
import { LARGE_NOTE_THRESHOLD } from "./notes.ts";

type Timer = ReturnType<typeof setTimeout>;

function backupTiming(length: number) {
  if (length <= 32 * 1024) return { idle: 150, maxWait: 500 };
  if (length <= LARGE_NOTE_THRESHOLD) return { idle: 300, maxWait: 1000 };
  return { idle: 500, maxWait: 2000 };
}

export function createDraftQueue(onFailure: () => void) {
  const pending = new Map<string, { tab: OpenTab; idle: Timer; deadline: Timer; maxWait: number }>();

  function cancel(id: string) {
    const entry = pending.get(id);
    if (!entry) return;
    clearTimeout(entry.idle);
    clearTimeout(entry.deadline);
    pending.delete(id);
    return entry.tab;
  }

  // IndexedDB transactions run in issue order. Never leave a delayed write
  // behind an immediate replacement or a discard for the same open instance.
  function discard(id: string) {
    cancel(id);
    void discardDraft(id).catch(onFailure);
  }

  function persist(tab: OpenTab) {
    const record = snapshot(tab);
    if (record) void storeDraft(record).catch(onFailure);
    else onFailure();
  }

  function flushOne(id: string) {
    const tab = cancel(id);
    if (tab) persist(tab);
  }

  function update(tab: OpenTab, prev?: OpenTab) {
    const { id, draft } = tab;
    if (draft === null) {
      if (prev?.draft != null || pending.has(id)) discard(id);
      return;
    }
    const metadataChanged = prev && (tab.abs !== prev.abs || tab.root !== prev.root
      || tab.file?.version !== prev.file?.version || tab.assets !== prev.assets);
    if (!metadataChanged && draft === prev?.draft) return;

    const entry = pending.get(id);
    const { idle, maxWait } = backupTiming(draft.length);
    // Protect the first edit and any change to the recovery identity or assets.
    // If a pending batch moves to a tighter tier, commit rather than extending
    // its original deadline or waiting out the slower tier.
    const firstBackup = prev?.draft == null && (draft.length <= LARGE_NOTE_THRESHOLD || !!tab.assets?.length);
    if (firstBackup || metadataChanged || (entry && entry.maxWait > maxWait)) {
      cancel(id);
      persist(tab);
      return;
    }

    // Growing into a slower tier must not postpone an earlier deadline.
    if (entry) clearTimeout(entry.idle);
    pending.set(id, { tab, idle: setTimeout(() => flushOne(id), idle),
      deadline: entry?.deadline ?? setTimeout(() => flushOne(id), maxWait),
      maxWait: entry?.maxWait ?? maxWait });
  }

  function flush() {
    for (const id of pending.keys()) flushOne(id);
  }

  return { update, discard, flush };
}
