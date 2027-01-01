import { useLayoutEffect, useState } from "react";
import { prepareAssets, type DraftAsset } from "../lib/attachments.ts";

export interface AttachmentProps {
  assets?: DraftAsset[];
  documentId: string;
  allowAssets: boolean;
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

export function nativeDropFiles(event: Event): File[] | null {
  const items = (event as CustomEvent<NativeDrop[] | null>).detail;
  if (!items) return null;
  try {
    return items.map(({ name, type, data }) => {
      const binary = atob(data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new File([bytes], name, { type });
    });
  } catch { return null; }
}

export function prepareEditorAssets(files: File[] | null, { assets, allowAssets, onAssetError }: AttachmentProps) {
  if (!files) { onAssetError("md.assetInvalid"); return; }
  if (!allowAssets) { onAssetError("md.assetFolder"); return; }
  try {
    return prepareAssets(files, assets);
  } catch (error) {
    onAssetError(error instanceof RangeError ? "md.assetLimit" : "md.assetInvalid");
  }
}
