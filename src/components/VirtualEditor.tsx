import { useLayoutEffect, useRef, useState } from "react";
import type { FilePayload } from "@/types";
import type { AttachmentProps } from "@/hooks/useAttachments";
import type { DraftAsset } from "@/lib/attachments";
import type { DocumentText } from "@/lib/documents";
import type { mountEditor } from "@/lib/large-editor";
import { label } from "@/lib/ui-labels";
import { useI18n } from "@/hooks/useI18n";

export interface VirtualProps extends Omit<AttachmentProps, "onChange"> {
  file: FilePayload;
  content: DocumentText;
  onChange: (text: DocumentText, assets?: DraftAsset[]) => void;
  locale: string;
  wrapLines?: boolean;
}

// Reading history can restore a position before the dynamic import finishes.
// Only the last request for this exact mount should reach the editor.
interface SourcePort {
  readonly doc: DocumentText;
  scrollTop: number;
  reveal(start: number, end: number): void;
}
export const virtualSources = new WeakMap<HTMLElement, SourcePort>();

export type EditorHandoff = { current: { from: number; to: number } | null };

export function VirtualEditor({ handoff, ...props }: VirtualProps & { handoff: EditorHandoff }) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const editor = useRef<ReturnType<typeof mountEditor> | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");

  useLayoutEffect(() => {
    latest.current = props;
    editor.current?.sync();
  });

  useLayoutEffect(() => {
    const node = host.current!;
    let disposed = false;
    let top = 0;
    let target: [number, number] | undefined;
    virtualSources.set(node, {
      get doc() { return editor.current?.doc ?? latest.current.content; },
      get scrollTop() { return editor.current?.scrollDOM.scrollTop ?? top; },
      set scrollTop(value) {
        target = undefined;
        top = value;
        if (editor.current) editor.current.scrollDOM.scrollTop = value;
      },
      reveal(start, end) {
        target = [start, end];
        editor.current?.reveal(start, end);
      },
    });
    void import("@/lib/large-editor").then(({ mountEditor }) => {
      if (disposed) return;
      const instance = mountEditor(node, () => latest.current);
      editor.current = instance;
      const caret = handoff.current;
      handoff.current = null;
      if (target) instance.reveal(...target);
      else if (caret && document.activeElement === document.body) {
        instance.reveal(caret.from, caret.to);
        instance.focus();
      } else instance.scrollDOM.scrollTop = top;
      setStatus("ready");
    }).catch(() => {
      if (disposed) return;
      editor.current?.destroy();
      editor.current = null;
      node.replaceChildren();
      setStatus("failed");
    });
    return () => {
      disposed = true;
      virtualSources.delete(node);
      handoff.current = editor.current?.focusedSelection ?? null;
      editor.current?.destroy();
      editor.current = null;
    };
  }, [handoff]);

  return (
    <div className="md-editor-wrap">
      <div ref={host} className="md-virtual-editor" data-drop-id={status === "ready" ? props.documentId : undefined} />
      {status !== "ready" && <div className="md-message" role={status === "failed" ? "alert" : "status"}>
        {status === "failed" ? label(props.locale, "md.editorFailed") : t("i18n.loading")}
      </div>}
    </div>
  );
}
