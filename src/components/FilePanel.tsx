import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FolderIcon, getFileIcon } from "./FileIcons";
import { TabActions } from "./OpenFiles";
import { label } from "@/lib/ui-labels";
import type { TreeEdit, TreeMenuTarget, TreeNode } from "@/types";

interface FilePanelProps {
  entries: TreeNode[];
  expanded: ReadonlySet<string>;
  onToggle: (path: string) => void;
  activePath: string | null;
  onOpen: (path: string) => void;
  filter: string;
  loading: boolean;
  error: string | null;
  locale: string;
  labels: { loading: string; emptyFolder: string; noMatches: string };
  /** Name of the open folder, rendered as the top row of the tree. */
  rootName: string;
  /** Opened tabs that live inside this folder, keyed by path relative to the root. */
  openFiles: Record<string, { dirty: boolean; saving: boolean }>;
  onClose: (path: string) => void;
  onSave: (path: string) => void;
  /** Right-click on a row (or blank tree area) opens the context menu. */
  onRowContextMenu: (target: TreeMenuTarget, x: number, y: number) => void;
  /** Inline create / rename currently in progress, if any. */
  edit: TreeEdit | null;
  editValue: string;
  editBusy: boolean;
  editError: string | null;
  onEditChange: (value: string) => void;
  onEditCommit: () => void;
  onEditCancel: () => void;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10" viewBox="0 0 10 10" fill="none"
      stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
      aria-hidden="true"
    >
      <polyline points="3 2 7 5 3 8" />
    </svg>
  );
}

/** Keeps files matching the query, and the folders that still hold one. */
function filterTree(nodes: TreeNode[], query: string): TreeNode[] {
  const q = query.toLowerCase();
  const out: TreeNode[] = [];
  for (const node of nodes) {
    if (node.type === "file") {
      if (node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q)) out.push(node);
      continue;
    }
    const children = node.children ? filterTree(node.children, query) : [];
    if (node.name.toLowerCase().includes(q)) {
      out.push({ ...node, children: node.children ?? [] });
    } else if (children.length > 0) {
      out.push({ ...node, children });
    }
  }
  return out;
}

/** Inline name field for creating or renaming a tree entry. */
function NameEditor({
  paddingLeft, icon, value, busy, placeholder, selectStem, locale, error, onChange, onCommit, onCancel,
}: {
  paddingLeft: number;
  icon: ReactNode;
  value: string;
  busy: boolean;
  placeholder: string;
  selectStem: boolean;
  locale: string;
  error: string | null;
  onChange: (value: string) => void;
  onCommit: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const cancelledRef = useRef(false);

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

  const submit = () => {
    if (cancelledRef.current || pendingRef.current || busy) return;
    pendingRef.current = true;
    Promise.resolve(onCommit()).finally(() => { pendingRef.current = false; });
  };

  return (
    <>
      <div className="md-tree-row md-tree-edit-row" style={{ paddingLeft }}>
        <span style={{ width: 10, flexShrink: 0 }} />
        <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: 0.85 }}>{icon}</span>
        <input
          ref={inputRef}
          className={`md-tree-input${error ? " is-error" : ""}`}
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-invalid={error ? true : undefined}
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              cancelledRef.current = true;
              onCancel();
            }
          }}
          onBlur={submit}
          onContextMenu={(event) => event.stopPropagation()}
        />
      </div>
      {error && (
        <div className="md-tree-note md-tree-error" role="alert" style={{ paddingLeft: paddingLeft + 28 }}>
          {error}
        </div>
      )}
    </>
  );
}

function TreeRows({
  nodes, depth, expanded, onToggle, activePath, onOpen, openFiles, onClose, onSave, locale, onRowContextMenu,
  edit, editValue, editBusy, editError, onEditChange, onEditCommit, onEditCancel,
}: {
  nodes: TreeNode[];
  depth: number;
  expanded: ReadonlySet<string>;
  onToggle: (path: string) => void;
  activePath: string | null;
  onOpen: (path: string) => void;
  openFiles: Record<string, { dirty: boolean; saving: boolean }>;
  onClose: (path: string) => void;
  onSave: (path: string) => void;
  locale: string;
  onRowContextMenu: (target: TreeMenuTarget, x: number, y: number) => void;
  edit: TreeEdit | null;
  editValue: string;
  editBusy: boolean;
  editError: string | null;
  onEditChange: (value: string) => void;
  onEditCommit: () => void;
  onEditCancel: () => void;
}) {
  const renderEditor = (padLeft: number, icon: ReactNode) => (
    <NameEditor
      paddingLeft={padLeft}
      icon={icon}
      value={editValue}
      busy={editBusy}
      placeholder={label(locale, "md.namePlaceholder")}
      selectStem={edit?.kind === "rename" && edit.type === "file"}
      locale={locale}
      error={editError}
      onChange={onEditChange}
      onCommit={onEditCommit}
      onCancel={onEditCancel}
    />
  );

  return (
    <>
      {nodes.map((node) => {
        const pad = 8 + depth * 14;
        if (node.type === "dir") {
          const open = expanded.has(node.path);
          const creating = edit && (edit.kind === "create-file" || edit.kind === "create-dir") && edit.parent === node.path;
          if (edit?.kind === "rename" && edit.path === node.path) {
            return (
              <Fragment key={node.path}>
                {renderEditor(pad, <FolderIcon size={14} open={open} />)}
              </Fragment>
            );
          }
          return (
            <Fragment key={node.path}>
              <div
                className="md-tree-row"
                role="button"
                tabIndex={0}
                aria-expanded={open}
                title={node.path}
                style={{ paddingLeft: pad }}
                onClick={() => onToggle(node.path)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onRowContextMenu({ type: "dir", path: node.path, name: node.name }, event.clientX, event.clientY);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onToggle(node.path); }
                }}
              >
                <Chevron open={open} />
                <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
                  <FolderIcon size={14} open={open} />
                </span>
                <span className="md-tree-name is-dir">{node.name}</span>
              </div>
              {open && (
                <>
                  {creating && renderEditor(pad + 14, <FolderIcon size={14} open />)}
                  {node.children && node.children.length > 0 && (
                    <TreeRows
                      nodes={node.children}
                      depth={depth + 1}
                      expanded={expanded}
                      onToggle={onToggle}
                      activePath={activePath}
                      onOpen={onOpen}
                      openFiles={openFiles}
                      onClose={onClose}
                      onSave={onSave}
                      locale={locale}
                      onRowContextMenu={onRowContextMenu}
                      edit={edit}
                      editValue={editValue}
                      editBusy={editBusy}
                      editError={editError}
                      onEditChange={onEditChange}
                      onEditCommit={onEditCommit}
                      onEditCancel={onEditCancel}
                    />
                  )}
                </>
              )}
            </Fragment>
          );
        }
        if (edit?.kind === "rename" && edit.path === node.path) {
          return (
            <Fragment key={node.path}>
              {renderEditor(pad, getFileIcon(editValue || node.name, 14))}
            </Fragment>
          );
        }
        const active = activePath === node.path;
        const opened = openFiles[node.path];
        return (
          <div
            key={node.path}
            className={`md-tree-row${active ? " is-active" : ""}`}
            role="button"
            tabIndex={0}
            aria-current={active ? "true" : undefined}
            title={node.path}
            style={{ paddingLeft: pad }}
            onClick={() => onOpen(node.path)}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRowContextMenu({ type: "file", path: node.path, name: node.name }, event.clientX, event.clientY);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(node.path); }
            }}
          >
            <span style={{ width: 10, flexShrink: 0 }} />
            <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: 0.85 }}>
              {getFileIcon(node.name, 14)}
            </span>
            <span className="md-tree-name">{node.name}</span>
            {opened && (
              <TabActions
                dirty={opened.dirty}
                saving={opened.saving}
                onSave={() => onSave(node.path)}
                onClose={() => onClose(node.path)}
                locale={locale}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

export function FilePanel({
  entries, expanded, onToggle, activePath, onOpen, filter, loading, error, locale, labels, rootName, openFiles, onClose, onSave,
  onRowContextMenu, edit, editValue, editBusy, editError, onEditChange, onEditCommit, onEditCancel,
}: FilePanelProps) {
  const query = filter.trim();
  const filtered = useMemo(() => (query ? filterTree(entries, query) : entries), [entries, query]);
  const [rootCollapsed, setRootCollapsed] = useState(false);

  // Starting an edit anywhere in the tree opens a collapsed root.
  useEffect(() => {
    if (edit) setRootCollapsed(false);
  }, [edit]);

  // While filtering, every folder that survived opens so matches show at once.
  const filterExpanded = useMemo(() => {
    if (!query) return expanded;
    const all = new Set<string>();
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.type === "dir") { all.add(node.path); if (node.children) walk(node.children); }
      }
    };
    walk(filtered);
    return all;
  }, [expanded, filtered, query]);

  const rootOpen = !rootCollapsed || query.length > 0;
  const rootCreating = edit !== null
    && (edit.kind === "create-file" || edit.kind === "create-dir")
    && edit.parent === "";
  let body: ReactNode;
  if (error) body = <div className="md-tree-note" role="alert">{error}</div>;
  else if (loading && entries.length === 0) body = <div className="md-tree-note">{labels.loading}</div>;
  else if (!rootOpen) body = null;
  else if (query && filtered.length === 0) body = <div className="md-tree-note">{label(locale, "md.noMatches")}</div>;
  else if (entries.length === 0 && !query && !rootCreating) body = <div className="md-tree-note">{labels.emptyFolder}</div>;
  else {
    body = (
      <>
        {rootCreating && edit && (edit.kind === "create-file" || edit.kind === "create-dir") && (
          <NameEditor
            paddingLeft={8 + 14}
            icon={edit.kind === "create-dir" ? <FolderIcon size={14} open /> : getFileIcon(editValue || "new.md", 14)}
            value={editValue}
            busy={editBusy}
            placeholder={label(locale, "md.namePlaceholder")}
            selectStem={false}
            locale={locale}
            error={editError}
            onChange={onEditChange}
            onCommit={onEditCommit}
            onCancel={onEditCancel}
          />
        )}
        <TreeRows
          nodes={filtered}
          depth={1}
          expanded={filterExpanded}
          onToggle={onToggle}
          activePath={activePath}
          onOpen={onOpen}
          openFiles={openFiles}
          onClose={onClose}
          onSave={onSave}
          locale={locale}
          onRowContextMenu={onRowContextMenu}
          edit={edit}
          editValue={editValue}
          editBusy={editBusy}
          editError={editError}
          onEditChange={onEditChange}
          onEditCommit={onEditCommit}
          onEditCancel={onEditCancel}
        />
      </>
    );
  }

  return (
    <>
      <div
        className="md-tree-row md-tree-root"
        role="button"
        tabIndex={0}
        aria-expanded={rootOpen}
        style={{ paddingLeft: 8 }}
        onClick={() => { if (!query) setRootCollapsed((value) => !value); }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onRowContextMenu({ type: "root", blank: false }, event.clientX, event.clientY);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!query) setRootCollapsed((value) => !value);
          }
        }}
      >
        <Chevron open={rootOpen} />
        <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
          <FolderIcon size={14} open={rootOpen} />
        </span>
        <span className="md-tree-name is-dir">{rootName}</span>
      </div>
      {body}
    </>
  );
}
