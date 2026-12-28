import { useEffect, useRef } from "react";
import { label } from "@/lib/ui-labels";
import type { DeleteTarget } from "@/types";

/** Last-chance confirmation before an entry is removed from disk. */
export function DeleteDialog({
  target,
  dirty,
  busy,
  error,
  locale,
  onCancel,
  onConfirm,
}: {
  target: DeleteTarget;
  dirty: boolean;
  busy: boolean;
  error: string | null;
  locale: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const backdropPressRef = useRef(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onCancel]);

  const isDir = target.type === "dir";

  return (
    <div
      className="md-confirm-backdrop"
      onPointerDown={(event) => { backdropPressRef.current = event.target === event.currentTarget; }}
      onPointerCancel={() => { backdropPressRef.current = false; }}
      onClick={(event) => {
        const pressedBackdrop = backdropPressRef.current;
        backdropPressRef.current = false;
        if (pressedBackdrop && event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="md-confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="md-confirm-title"
      >
        <strong id="md-confirm-title" className="md-confirm-title">
          {label(locale, isDir ? "md.deleteFolderTitle" : "md.deleteFileTitle")}
        </strong>
        <div className="md-confirm-target">{target.name}</div>
        <p className="md-confirm-hint">
          {label(locale, isDir ? "md.deleteFolderHint" : "md.deleteFileHint")}
        </p>
        {dirty && (
          <p className="md-confirm-hint md-confirm-dirty">{label(locale, "md.deleteDirtyHint")}</p>
        )}
        {error && <p className="md-confirm-error" role="alert">{error}</p>}
        <div className="md-confirm-actions">
          <button
            ref={cancelRef}
            type="button"
            className="md-confirm-btn"
            onClick={onCancel}
            disabled={busy}
          >
            {label(locale, "md.cancel")}
          </button>
          <button
            type="button"
            className="md-confirm-btn is-danger"
            onClick={onConfirm}
            disabled={busy || !!error}
          >
            {label(locale, busy ? "md.trashing" : "md.delete")}
          </button>
        </div>
      </div>
    </div>
  );
}
