import type { ViewMode } from "../types";
import type { DocumentText } from "./documents";
import { LARGE_NOTE_THRESHOLD } from "./notes.ts";
import { SECTION_THRESHOLD } from "./preview-sections.ts";

export function previewDelay(mode: ViewMode, content: DocumentText) {
  // Disk snapshots, saves and undo back to the baseline are already strings.
  if (mode !== "split" || typeof content === "string" || content.length < SECTION_THRESHOLD) return 0;
  return content.length > LARGE_NOTE_THRESHOLD ? 300 : 100;
}

// A bounded window for medium notes. For multi-MiB edits wait for a pause
// rather than reparsing the entire section map while the user is typing.
export function createPreviewQueue(publish: (content: DocumentText) => void) {
  let pending: { content: DocumentText; timer: ReturnType<typeof setTimeout> } | undefined;

  function cancel() {
    if (pending) clearTimeout(pending.timer);
    pending = undefined;
  }

  function update(content: DocumentText, delay: number) {
    if (delay === 300) cancel();
    if (!delay) {
      cancel();
      publish(content);
    } else if (pending) {
      pending.content = content;
    } else {
      const entry = { content, timer: setTimeout(() => {
        pending = undefined;
        publish(entry.content);
      }, delay) };
      pending = entry;
    }
  }

  return { update, cancel };
}
