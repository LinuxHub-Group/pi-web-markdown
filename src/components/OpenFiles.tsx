import { useEffect, useState } from "react";
import { getFileIcon } from "./FileIcons";
import { label } from "@/lib/ui-labels";

export interface TabStatus {
  dirty: boolean;
  canSave: boolean;
}

/** Save ("M" → floppy on hover) and close ("x") controls shared by the open-files list and file tree rows. */
export function TabActions({ dirty, canSave, onSave, onClose, locale }: TabStatus & {
  onSave: () => void;
  onClose: () => void;
  locale: string;
}) {
  const [confirming, setConfirming] = useState(false);
  // A saved tab is no longer modified: drop any pending prompt.
  useEffect(() => {
    if (!dirty) setConfirming(false);
  }, [dirty]);
  const saveTitle = label(locale, canSave ? "md.saveFile" : "md.unsaved");
  const closeTitle = label(locale, "md.closeFile");
  if (dirty && confirming) {
    return (
      <span
        className="md-tab-confirm"
        onClick={(event) => event.stopPropagation()}
      >
        <span className="md-tab-confirm-text">{label(locale, "md.discardChanges")}</span>
        <button
          type="button"
          className="md-tab-confirm-btn md-tab-discard"
          title={label(locale, "md.discardChanges")}
          onClick={(event) => {
            event.stopPropagation();
            setConfirming(false);
            onClose();
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {label(locale, "md.yes")}
        </button>
        <button
          type="button"
          className="md-tab-confirm-btn md-tab-cancel"
          onClick={(event) => {
            event.stopPropagation();
            setConfirming(false);
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {label(locale, "md.no")}
        </button>
      </span>
    );
  }
  return (
    <>
      {dirty && (
        <button
          type="button"
          className="md-tab-action md-tab-save"
          title={canSave ? `${saveTitle} (Ctrl+S)` : saveTitle}
          aria-label={saveTitle}
          disabled={!canSave}
          onClick={(event) => {
            event.stopPropagation();
            onSave();
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <span className="md-tab-m" aria-hidden="true">M</span>
          <svg
            className="md-tab-save-icon"
            width="14" height="14" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
            <polyline points="17 21 17 13 7 13 7 21" />
            <polyline points="7 3 7 8 15 8" />
          </svg>
        </button>
      )}
      <button
        type="button"
        className="md-tab-action md-tab-close"
        title={closeTitle}
        aria-label={closeTitle}
        onClick={(event) => {
          event.stopPropagation();
          if (dirty) setConfirming(true);
          else onClose();
        }}
        onKeyDown={(event) => event.stopPropagation()}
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
    <div className="md-open-list">
      {files.map((item) => {
        const active = activeKey === item.key;
        return (
          <div
            key={item.key}
            className={`md-tree-row md-open-row${active ? " is-active" : ""}`}
            role="button"
            tabIndex={0}
            aria-current={active ? "true" : undefined}
            title={item.abs}
            onClick={() => onActivate(item.key)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onActivate(item.key);
              }
            }}
          >
            <span style={{ width: 10, flexShrink: 0 }} />
            <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: 0.85 }}>
              {getFileIcon(item.name, 14)}
            </span>
            <span className="md-tree-name">{item.name}</span>
            <TabActions
              dirty={item.dirty}
              canSave={item.canSave}
              onSave={() => onSave(item.key)}
              onClose={() => onClose(item.key)}
              locale={locale}
            />
          </div>
        );
      })}
    </div>
  );
}
