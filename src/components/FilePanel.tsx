import { Fragment, useMemo, useState, type ReactNode } from "react";
import { FolderIcon, getFileIcon } from "./FileIcons";
import { TabActions } from "./OpenFiles";
import { label } from "@/lib/ui-labels";
import type { TreeMenuTarget, TreeNode } from "@/types";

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

function RowMenu({ node, locale, open }: {
  node: TreeNode; locale: string; open: FilePanelProps["onRowContextMenu"];
}) {
  const title = label(locale, "md.moreActions");
  return (
    <button type="button" className="md-row-menu" title={title} aria-label={`${title}: ${node.name}`}
      aria-haspopup="menu" onKeyDown={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation();
        const { right, bottom } = event.currentTarget.getBoundingClientRect();
        open({ type: node.type, path: node.path, name: node.name }, right, bottom);
      }}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <circle cx="2.5" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="13.5" cy="8" r="1.4" />
      </svg>
    </button>
  );
}

function TreeRows({
  nodes, depth, expanded, onToggle, activePath, onOpen, openFiles, onClose, onSave, locale, onRowContextMenu,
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
}) {
  return (
    <>
      {nodes.map((node) => {
        const pad = 8 + depth * 14;
        if (node.type === "dir") {
          const open = expanded.has(node.path);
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
                <RowMenu node={node} locale={locale} open={onRowContextMenu} />
              </div>
              {open && node.children && node.children.length > 0 && (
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
                />
              )}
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
            <RowMenu node={node} locale={locale} open={onRowContextMenu} />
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
  onRowContextMenu,
}: FilePanelProps) {
  const query = filter.trim();
  const filtered = useMemo(() => (query ? filterTree(entries, query) : entries), [entries, query]);
  const [rootCollapsed, setRootCollapsed] = useState(false);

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
  let body: ReactNode;
  if (error) body = <div className="md-tree-note" role="alert">{error}</div>;
  else if (loading && entries.length === 0) body = <div className="md-tree-note">{labels.loading}</div>;
  else if (!rootOpen) body = null;
  else if (query && filtered.length === 0) body = <div className="md-tree-note">{label(locale, "md.noMatches")}</div>;
  else if (entries.length === 0 && !query) body = <div className="md-tree-note">{labels.emptyFolder}</div>;
  else {
    body = (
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
      />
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
