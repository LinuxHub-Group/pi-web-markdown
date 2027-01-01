import { useEffect, useRef, useState } from "react";
import { getFileIcon } from "./FileIcons";
import { canSaveTab, tabIsDirty, type OpenTab } from "@/lib/documents";
import { label } from "@/lib/ui-labels";

export interface TabStatus {
  dirty: boolean;
  canSave: boolean;
  saving?: boolean;
  conflict?: boolean;
}

export function tabStatus(tab: OpenTab): TabStatus {
  return { dirty: tabIsDirty(tab), canSave: canSaveTab(tab), saving: tab.saving, conflict: !!tab.conflict };
}

type RowActions = TabStatus & {
  onSave: () => void;
  onClose: () => void;
  locale: string;
  active: boolean;
  name: string;
};

function SaveMarker({ canSave, onSave, locale, active, name, saving = false, conflict }: RowActions) {
  const title = label(locale, saving ? "md.saving" : conflict ? "md.saveBlocked" : canSave ? "md.saveFile" : "md.unsaved");
  return (
    <button type="button" className="md-tab-action md-tab-save" disabled={!canSave}
      title={canSave && active ? `${title} (Ctrl+S)` : title} aria-label={`${title}: ${name}`} aria-busy={saving}
      aria-keyshortcuts={canSave && active ? "Control+s Meta+s" : undefined}
      onMouseDown={event => event.preventDefault()} onClick={onSave}>
      <span className="md-tab-m" aria-hidden="true">M</span>
      <svg className="md-tab-save-icon" width="14" height="14" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
        <polyline points="17 21 17 13 7 13 7 21" />
        <polyline points="7 3 7 8 15 8" />
      </svg>
    </button>
  );
}

export function TabActions(props: RowActions) {
  const { dirty, onClose, locale, name } = props;
  const [confirming, setConfirming] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const cancel = () => {
    setConfirming(false);
    requestAnimationFrame(() => closeButton.current?.focus({ preventScroll: true }));
  };
  // A saved tab is no longer modified: drop any pending prompt.
  useEffect(() => {
    if (!dirty) setConfirming(false);
  }, [dirty]);
  const closeTitle = label(locale, "md.closeFile");
  if (dirty && confirming) {
    return (
      <span className="md-tab-confirm" role="group" aria-label={label(locale, "md.discardChanges")}
        onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); cancel(); }
        }}>
        <span className="md-tab-confirm-text">{label(locale, "md.discardChanges")}</span>
        <button
          type="button"
          className="md-tab-confirm-btn md-tab-discard"
          title={label(locale, "md.discardChanges")}
          onClick={() => { setConfirming(false); onClose(); }}
        >
          {label(locale, "md.yes")}
        </button>
        <button
          type="button"
          className="md-tab-confirm-btn md-tab-cancel"
          autoFocus
          onClick={cancel}
        >
          {label(locale, "md.no")}
        </button>
      </span>
    );
  }
  return (
    <>
      {dirty && <SaveMarker {...props} />}
      <button
        type="button"
        className="md-tab-action md-tab-close"
        title={closeTitle}
        aria-label={`${closeTitle}: ${name}`}
        ref={closeButton}
        onClick={() => {
          if (dirty) setConfirming(true);
          else onClose();
        }}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <line x1="2" y1="2" x2="8" y2="8" />
          <line x1="8" y1="2" x2="2" y2="8" />
        </svg>
      </button>
    </>
  );
}

export interface OpenFileItem extends TabStatus {
  key: string;
  name: string;
  abs: string;
}

interface OpenFilesProps {
  files: OpenFileItem[];
  activeKey: string | null;
  onActivate: (key: string) => void;
  onClose: (key: string) => void;
  onSave: (key: string) => void;
  locale: string;
}

/**
 * The "open files" section of the sidebar: tabs from outside the open folder
 * (when no folder is open, every tab). Files inside the folder are shown in
 * the file tree instead.
 */
export function OpenFiles({ files, activeKey, onActivate, onClose, onSave, locale }: OpenFilesProps) {
  return (
    <section className="md-side-section md-open-section" aria-label={label(locale, "md.openFiles")}>
      {files.map((item) => {
        const active = activeKey === item.key;
        return (
          <div
            key={item.key}
            className={`md-tree-row md-open-row${active ? " is-active" : ""}`}
            title={item.abs}
          >
            <button type="button" className="md-tree-link md-file-link" aria-current={active ? "true" : undefined}
              onClick={() => onActivate(item.key)}>
              {getFileIcon(item.name, 16)}
              <span className="md-tree-name">{item.name}</span>
            </button>
            <TabActions
              dirty={item.dirty} canSave={item.canSave} saving={item.saving} conflict={item.conflict}
              active={active} name={item.abs}
              onSave={() => onSave(item.key)}
              onClose={() => onClose(item.key)}
              locale={locale}
            />
          </div>
        );
      })}
    </section>
  );
}
