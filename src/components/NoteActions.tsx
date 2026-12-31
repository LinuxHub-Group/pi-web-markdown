import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { canSaveTab, type OpenTab } from "@/lib/documents";
import { editableNote, needsSafeWrap, readOnlyMessage } from "@/lib/notes";
import { label } from "@/lib/ui-labels";
import type { ViewMode } from "@/types";
import type { Heading } from "@/lib/reading";
import { Outline } from "./Outline";
import { WorkspaceIcon } from "./WorkspaceActions";

interface QuickOutlineProps {
  locale: string;
  viewerRef: RefObject<HTMLElement | null>;
  getHeadings: () => readonly Heading[];
  onJump: (line: number) => void;
  mode: ViewMode;
}

// Checking the already rendered headings avoids parsing long notes a second
// time. Use cached source locations for sectioned previews and the open menu.
function QuickOutline({ locale, viewerRef, getHeadings, onJump, mode, enabled }: QuickOutlineProps & { enabled: boolean }) {
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const expanded = enabled && available && open;
  useEffect(() => {
    if (!enabled) {
      setAvailable(false);
      setOpen(false);
      return;
    }
    const refresh = () => {
      const rendered = viewerRef.current?.querySelectorAll(".markdown-file-preview :is(h1,h2,h3,h4,h5,h6)[data-source-line]");
      const visible = !!rendered && (rendered.length >= 3 ||
        (!!viewerRef.current?.querySelector(".md-preview-sections") && getHeadings().length >= 3));
      setAvailable(visible);
      if (!visible) setOpen(false);
    };
    if (mode === "preview") { refresh(); return; }
    const timer = window.setTimeout(refresh, 350);
    return () => window.clearTimeout(timer);
  }, [viewerRef, getHeadings, mode, enabled]);

  useLayoutEffect(() => {
    if (!expanded) return;
    root.current?.querySelector<HTMLButtonElement>(".md-outline-item")?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [expanded]);

  const title = label(locale, "md.outline");
  const close = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  return (
    <div className="md-quick-outline" ref={root}>
      <button type="button" className="md-icon-btn" ref={button} aria-label={title} title={title}
        disabled={!enabled || !available} aria-expanded={expanded} aria-haspopup="dialog" aria-controls={expanded ? id : undefined}
        onClick={() => setOpen(!open)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13" />
        </svg>
      </button>
      {expanded && <div className="md-quick-panel" role="dialog" aria-label={title} id={id}
        onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); close(); return; }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".md-outline-item"));
          if (!rows.length) return;
          event.preventDefault();
          const index = rows.indexOf(event.target as HTMLButtonElement);
          rows[(index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length].focus();
        }}>
        <Outline locale={locale} headings={getHeadings()} onClose={close} onSelect={line => { close(); onJump(line); }} />
      </div>}
    </div>
  );
}

interface NoteActionsProps extends QuickOutlineProps {
  tab: OpenTab;
  previewLabel: string;
  wrapLines: boolean;
  onWrap: () => void;
  onMode: (mode: ViewMode) => void;
  onSave: () => void;
}

export function NoteActions({ tab, mode, locale, previewLabel, wrapLines, onWrap, onMode, onSave, viewerRef, getHeadings, onJump }: NoteActionsProps) {
  const { file, saving, conflict } = tab;
  if (!file) return null;
  const editable = editableNote(file);
  const hint = editable ? undefined : label(locale, readOnlyMessage(file));
  const wrap = label(locale, "md.wrap");
  const canWrap = file.kind === "text" ? !needsSafeWrap(tab.draft?.toString() ?? file.content ?? "") : editable && mode !== "preview";
  const saved = !saving && tab.saveFeedback?.saved && tab.draft === null;
  const saveLabel = label(locale, saving ? "md.saving" : saved ? "md.saved" : "md.save");
  const saveTitle = conflict ? label(locale, "md.saveBlocked")
    : hint ?? (saving || saved ? saveLabel : `${label(locale, "md.saveFile")} (Ctrl+S)`);
  return (
    <>
      <QuickOutline locale={locale} viewerRef={viewerRef} getHeadings={getHeadings} mode={mode} onJump={onJump}
        enabled={file.kind === "markdown" && mode !== "source"} />
      <button type="button" className="md-icon-btn md-wrap-toggle" title={wrap} aria-pressed={canWrap && wrapLines}
        aria-label={wrap} disabled={!canWrap} onClick={onWrap}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 5h18M3 11h14a4 4 0 0 1 0 8h-4m3-3-3 3 3 3M3 18h5" />
        </svg>
      </button>
      <div className="file-viewer-mode-switch" role="group" aria-label={label(locale, "md.viewMode")} title={hint}>
        {(["preview", "source", "split"] as const).map(item => {
          const name = item === "preview" ? previewLabel : label(locale, item === "source" ? "md.sourceMode" : "md.splitMode");
          const detail = item === "preview" ? "" : label(locale, item === "split" ? "md.splitModeHint" : "md.sourceModeHint");
          return <button key={item} type="button" className="file-viewer-mode-button" disabled={!editable}
            aria-label={name} aria-pressed={editable && mode === item} onClick={() => onMode(item)}
            title={hint ?? (detail ? `${name} · ${detail}` : name)}>
            <WorkspaceIcon name={item} /><span>{name}</span>
          </button>;
        })}
      </div>
      <span title={saveTitle} className="md-save-slot">
        <button type="button" className={`md-save-button${saved ? " is-saved" : ""}`} disabled={!canSaveTab(tab)}
          aria-label={saveLabel} aria-live="polite" aria-busy={!!saving} aria-keyshortcuts="Control+s Meta+s" onClick={onSave}
          onMouseDown={event => event.preventDefault()}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
            <path d={saving ? "M21 12a9 9 0 1 1-9-9" : saved ? "M4 12l5 5L20 6" : "M4 3h12l5 5v13H3V3zM7 3v6h9V3M7 21v-8h10v8"} />
          </svg>
        </button>
      </span>
    </>
  );
}
