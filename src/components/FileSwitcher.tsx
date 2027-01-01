import { useId, useLayoutEffect, useRef, useState } from "react";
import type { OpenTab } from "@/lib/documents";
import { getFileDirectory, getFileName } from "@/lib/file-paths";
import { label } from "@/lib/ui-labels";
import { getFileIcon } from "./FileIcons";
import { TabActions, tabStatus } from "./OpenFiles";
import "@/styles/reading.css";

interface SwitcherProps {
  tabs: readonly OpenTab[];
  activeKey: string | null;
  locale: string;
  onActivate: (key: string) => void;
  onSave: (key: string) => void;
  onClose: (key: string) => void;
}

export function FileSwitcher({ tabs, activeKey, locale, onActivate, onSave, onClose }: SwitcherProps) {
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
      if (open && !event.defaultPrevented && event.key === "Escape") { event.preventDefault(); close(); }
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
      {open && <OpenTabList id={id} tabs={tabs} activeKey={activeKey} locale={locale} onClose={onClose} onSave={onSave}
        onActivate={key => { close(); onActivate(key); }} />}
    </div>
  );
}

/** Use the full tab list, not the filtered subset shown outside the folder tree. */
export function OpenTabList({ id, tabs, activeKey, locale, onActivate, onSave, onClose }: SwitcherProps & { id: string }) {
  const list = useRef<HTMLDivElement>(null);
  const closedIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    const choices = list.current?.querySelectorAll<HTMLButtonElement>(".md-tab-choice");
    const index = closedIndex.current;
    closedIndex.current = null;
    if (!choices?.length) return;
    // Keep the neighboring row in view even when closing a background file.
    const next = index === null ? list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')
      : choices[Math.min(index, choices.length - 1)];
    (next ?? choices[0]).focus();
  }, [activeKey, tabs.length]);

  return (
    <div ref={list} id={id} className="md-quick-panel md-tab-list" role="dialog" aria-label={label(locale, "md.openFiles")}
      onKeyDown={event => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".md-tab-choice"));
        const row = (event.target as HTMLElement).closest(".md-tree-row");
        const index = rows.findIndex(choice => choice.parentElement === row);
        const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        rows[next]?.focus();
      }}>
      {tabs.map((tab, index) => {
        const name = tab.file?.name ?? getFileName(tab.abs);
        const active = tab.key === activeKey;
        return <div key={tab.id} className={`md-tree-row${active ? " is-active" : ""}`}>
          <button type="button" title={tab.abs} aria-current={active ? "true" : undefined}
            className="md-tab-choice" onClick={() => onActivate(tab.key)}>
            {getFileIcon(name, 16)}
            <span className="md-tab-info">
              <span className="md-tree-name">{name}</span>
              <span className="md-tab-directory"><bdi dir="ltr">{getFileDirectory(tab.abs)}</bdi></span>
            </span>
          </button>
          <TabActions {...tabStatus(tab)} locale={locale} active={active} name={tab.abs}
            onSave={() => {
              // The save button disappears on success; keep keyboard focus in this row.
              list.current?.querySelectorAll<HTMLButtonElement>(".md-tab-choice")[index]?.focus({ preventScroll: true });
              onSave(tab.key);
            }}
            onClose={() => { closedIndex.current = index; onClose(tab.key); }} />
        </div>;
      })}
    </div>
  );
}
