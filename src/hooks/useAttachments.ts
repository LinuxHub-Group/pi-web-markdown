import { useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { clipboardAssets, prepareAssets, type DraftAsset } from "@/lib/attachments";
import { insertEditorText, pasteIntoEditor } from "@/lib/markdown-paste";

export interface AttachmentProps {
  assets?: DraftAsset[];
  documentId: string;
  allowAssets: boolean;
  onChange: (value: string, assets?: DraftAsset[]) => void;
  onAssetError: (key: string) => void;
}

export function useBlobUrl(blob: Blob) {
  const [url, setUrl] = useState<string>();
  useLayoutEffect(() => {
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

// WebView2 intercepts native file drops. The host sends only bytes of the
// dropped files, never a grant to read arbitrary siblings of a dropped PDF.
interface NativeDrop { name: string; type: string; data: string }

export function useEditorInput({ assets, allowAssets, onChange, onAssetError }: AttachmentProps, markdown: boolean) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const plainPaste = useRef(false);
  const inserting = useRef<DraftAsset[] | undefined>(undefined);
  const change = (value: string) => onChange(value, inserting.current);

  function attach(files: File[]) {
    const editor = ref.current;
    if (!editor || !markdown || editor.readOnly || composing.current) return;
    if (!allowAssets) { onAssetError("md.assetFolder"); return; }
    try {
      const prepared = prepareAssets(files, assets);
      editor.focus();
      // Native insertText emits React's onChange synchronously. Keep the bytes
      // and new text in a single document update, including the fallback path.
      inserting.current = prepared.assets;
      insertEditorText(editor, prepared.text, change);
    } catch (error) {
      onAssetError(error instanceof RangeError ? "md.assetLimit" : "md.assetInvalid");
    } finally {
      inserting.current = undefined;
    }
  }

  useLayoutEffect(() => {
    const editor = ref.current;
    if (!markdown || !editor) return;
    const receive = (event: Event) => {
      const items = (event as CustomEvent<NativeDrop[] | null>).detail;
      if (!items) { onAssetError("md.assetInvalid"); return; }
      attach(items.map(({ name, type, data }) => {
        const binary = atob(data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new File([bytes], name, { type });
      }));
    };
    editor.addEventListener("pi-md-attach", receive);
    return () => editor.removeEventListener("pi-md-attach", receive);
  });

  return {
    ref, change, composing, plainPaste,
    onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
      if (!markdown || event.currentTarget.readOnly || composing.current || plainPaste.current) return;
      const files = clipboardAssets(event.clipboardData);
      if (files.length) {
        event.preventDefault();
        attach(files);
      } else pasteIntoEditor(event, event.currentTarget, change);
    },
    onDragOver(event: DragEvent<HTMLTextAreaElement>) {
      if (markdown && event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDrop(event: DragEvent<HTMLTextAreaElement>) {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      attach(Array.from(event.dataTransfer.files));
    },
  };
}
