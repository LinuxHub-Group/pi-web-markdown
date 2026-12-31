import { useId, useLayoutEffect, useRef, useState } from "react";
import { tabIsDirty, type OpenTab } from "@/lib/documents";
import { getFileDirectory, getFileName } from "@/lib/file-paths";
import { label } from "@/lib/ui-labels";
import { getFileIcon } from "./FileIcons";
import "@/styles/reading.css";

interface SwitcherProps {
  tabs: readonly OpenTab[];
  activeKey: string | null;
  locale: string;
  onActivate: (key: string) => void;
}

export function FileSwitcher({ tabs, activeKey, locale, onActivate }: SwitcherProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const title = label(locale, "md.switchFile");

  useLayoutEffect(() => {
    if (!open) return;
    if (!tabs.length) { setOpen(false); return; }
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open, tabs.length]);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <div className="md-file-switcher" ref={root} onKeyDown={event => {
      if (open && event.key === "Escape") { event.preventDefault(); close(); }
    }}>
      <button type="button" className="md-icon-btn" ref={trigger} title={title} aria-label={title}
        disabled={!tabs.length} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)} onKeyDown={event => {
          if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); }
        }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="7" width="12" height="14" rx="2" />
          <path d="M7 3h10a2 2 0 0 1 2 2v6M7 12h4m-4 4h3m7 0 2.5 3 2.5-3" />
        </svg>
      </button>
      {open && <OpenTabList id={id} tabs={tabs} activeKey={activeKey} locale={locale}
        onActivate={key => { close(); onActivate(key); }} />}
    </div>
  );
}

/** Use the full tab list, not the filtered subset shown outside the folder tree. */
export function OpenTabList({ id, tabs, activeKey, locale, onActivate }: SwitcherProps & { id: string }) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const current = list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')
      ?? list.current?.querySelector("button");
    current?.focus();
  }, [activeKey]);

  return (
    <div ref={list} id={id} className="md-quick-panel md-tab-list" role="dialog" aria-label={label(locale, "md.openFiles")}
      onKeyDown={event => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const rows = Array.from(event.currentTarget.querySelectorAll("button"));
        const index = rows.indexOf(event.target as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        rows[next]?.focus();
      }}>
      {tabs.map(tab => {
        const name = tab.file?.name ?? getFileName(tab.abs);
        const active = tab.key === activeKey;
        return <button key={tab.id} type="button" title={tab.abs} aria-current={active ? "true" : undefined}
          className={`md-tree-row md-tab-choice${active ? " is-active" : ""}`} onClick={() => onActivate(tab.key)}>
          {getFileIcon(name, 16)}
          <span className="md-tab-info">
            <span className="md-tree-name">{name}</span>
            <span className="md-tab-directory"><bdi dir="ltr">{getFileDirectory(tab.abs)}</bdi></span>
          </span>
          {tabIsDirty(tab) && <span className="md-dirty-dot" role="img" aria-label={label(locale, "md.unsaved")} />}
          {active && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" aria-hidden="true">
            <path d="M4 12l5 5L20 6" />
          </svg>}
        </button>;
      })}
    </div>
  );
}
