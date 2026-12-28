import { useEffect, useRef } from "react";
import { label } from "@/lib/ui-labels";
import type { TreeEdit } from "@/types";

/** Modal name field shared by new file / new folder / rename. */
export function EntryDialog({
  edit,
  location,
  value,
  busy,
  error,
  locale,
  onChange,
  onSubmit,
  onCancel,
}: {
  edit: TreeEdit;
  location: string;
  value: string;
  busy: boolean;
  error: string | null;
  locale: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const backdropPressRef = useRef(false);

  const titleKey = edit.kind === "rename"
    ? "md.renameTitle"
    : edit.kind === "create-dir" ? "md.menuNewFolder" : "md.menuNewFile";
  const submitKey = edit.kind === "rename" ? "md.menuRename" : "md.create";
  const selectStem = edit.kind === "rename" && edit.type === "file";
  const newNote = edit.kind === "create-file";

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (selectStem) {
      const dot = value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : value.length);
    } else {
      input.select();
    }
    // Select once on mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onCancel]);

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
        role="dialog"
        aria-modal="true"
        aria-labelledby="md-entry-title"
      >
        <strong id="md-entry-title" className="md-confirm-title">
          {label(locale, titleKey)}
        </strong>
        {location && (
          <div className="md-confirm-sub" title={location}>
            {label(locale, "md.location")}: <span>{location}</span>
          </div>
        )}
        <div className={newNote ? "md-note-name" : undefined}>
          <input
            ref={inputRef}
            className={`md-confirm-input${error ? " is-error" : ""}`}
            value={value}
            placeholder={label(locale, "md.namePlaceholder")}
            aria-label={label(locale, "md.namePlaceholder")}
            aria-describedby={newNote ? "md-note-suffix" : undefined}
            aria-invalid={error ? true : undefined}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                if (!busy) onSubmit();
              }
            }}
          />
          {newNote && <span id="md-note-suffix" className={/\.md$/i.test(value.trim()) ? "is-typed" : undefined}>.md</span>}
        </div>
        {error && <p className="md-confirm-error" role="alert">{error}</p>}
        <div className="md-confirm-actions">
          <button
            type="button"
            className="md-confirm-btn"
            onClick={onCancel}
            disabled={busy}
          >
            {label(locale, "md.cancel")}
          </button>
          <button
            type="button"
            className="md-confirm-btn is-primary"
            onClick={onSubmit}
            disabled={busy}
          >
            {label(locale, submitKey)}
          </button>
        </div>
      </div>
    </div>
  );
}
