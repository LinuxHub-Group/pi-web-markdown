import { snapshot, type OpenTab } from "./documents.ts";
import { discardDraft, storeDraft } from "./drafts.ts";
import { LARGE_NOTE_THRESHOLD } from "./notes.ts";

type Timer = ReturnType<typeof setTimeout>;

export function createDraftQueue(onFailure: () => void) {
  const pending = new Map<string, { tab: OpenTab; idle: Timer; deadline: Timer }>();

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
      if (prev?.draft != null) discard(id);
      return;
    }
    if (prev && draft === prev.draft && tab.abs === prev.abs && tab.root === prev.root
      && tab.file?.version === prev.file?.version && tab.assets === prev.assets) return;
    if (typeof draft === "string" && draft.length <= LARGE_NOTE_THRESHOLD) {
      cancel(id);
      persist(tab);
      return;
    }

    // Both timers look up the latest immutable tab, including any rename or
    // new baseline after a save. Only the idle timer restarts on each edit.
    const entry = pending.get(id);
    if (entry) clearTimeout(entry.idle);
    pending.set(id, { tab, idle: setTimeout(() => flushOne(id), 500),
      deadline: entry?.deadline ?? setTimeout(() => flushOne(id), 2000) });
  }

  function flush() {
    for (const id of pending.keys()) flushOne(id);
  }

  return { update, discard, flush };
}
