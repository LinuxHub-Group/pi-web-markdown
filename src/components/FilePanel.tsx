import { Fragment, useMemo, useState, type ReactNode } from "react";
import { FolderIcon, getFileIcon } from "./FileIcons";
import { WorkspaceIcon } from "./WorkspaceActions";
import { TabActions, type TabStatus } from "./OpenFiles";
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
  onCreateRoot?: (kind: "create-file" | "create-dir") => void;
  /** Opened tabs that live inside this folder, keyed by path relative to the root. */
  openFiles: Record<string, TabStatus>;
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
      className="md-chevron" stroke="var(--text-muted)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      style={{ transform: open ? "rotate(90deg)" : "none" }}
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
  node: TreeNode | { type: "root"; name: string }; locale: string; open: FilePanelProps["onRowContextMenu"];
}) {
  const title = label(locale, "md.moreActions");
  return (
    <button type="button" className="md-row-menu" title={title} aria-label={`${title}: ${node.name}`}
      aria-haspopup="menu"
      onClick={event => {
        const { right, bottom } = event.currentTarget.getBoundingClientRect();
        open(node.type === "root" ? { type: "root", blank: false }
          : { type: node.type, path: node.path, name: node.name }, right, bottom);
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
  openFiles: Record<string, TabStatus>;
  onClose: (path: string) => void;
  onSave: (path: string) => void;
  locale: string;
  onRowContextMenu: (target: TreeMenuTarget, x: number, y: number) => void;
}) {
  // Loose files sit above folders at every level, both at the same depth.
  const ordered = [...nodes.filter(node => node.type === "file"), ...nodes.filter(node => node.type === "dir")];
  return (
    <>
      {ordered.map((node) => {
        const pad = `calc(8px + ${Math.min(depth, 6)} * var(--md-indent))`;
        if (node.type === "dir") {
          const open = expanded.has(node.path);
          return (
            <Fragment key={node.path}>
              <div
                className="md-tree-row"
                title={node.path}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onRowContextMenu({ type: "dir", path: node.path, name: node.name }, event.clientX, event.clientY);
                }}
              >
                <button type="button" className="md-tree-link" style={{ paddingLeft: pad }} aria-expanded={open}
                  onClick={() => onToggle(node.path)}>
                  <Chevron open={open} />
                  <FolderIcon size={16} open={open} />
                  <span className="md-tree-name is-dir">{node.name}</span>
                </button>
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
            title={node.path}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRowContextMenu({ type: "file", path: node.path, name: node.name }, event.clientX, event.clientY);
            }}
          >
            <button type="button" className="md-tree-link md-file-link" aria-current={active ? "true" : undefined}
              style={{ paddingLeft: `calc(${pad} + 16px)` }} onClick={() => onOpen(node.path)}>
              {getFileIcon(node.name, 16)}
              <span className="md-tree-name">{node.name}</span>
            </button>
            <RowMenu node={node} locale={locale} open={onRowContextMenu} />
            {opened && (
              <TabActions
                dirty={opened.dirty}
                canSave={opened.canSave}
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
  onRowContextMenu, onCreateRoot,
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
  else if (query && filtered.length === 0) body = <div className="md-tree-note" role="status">{labels.noMatches}</div>;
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
        title={rootName}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onRowContextMenu({ type: "root", blank: false }, event.clientX, event.clientY);
        }}
      >
        <button type="button" className="md-tree-link" aria-expanded={rootOpen}
          onClick={() => { if (!query) setRootCollapsed((value) => !value); }}>
          <Chevron open={rootOpen} />
          <FolderIcon size={16} open={rootOpen} />
          <span className="md-tree-name is-dir">{rootName}</span>
        </button>
        {onCreateRoot && (["menuNewFile", "menuNewFolder"] as const).map(action => {
          const title = label(locale, `md.${action}`);
          return <button key={action} type="button" className="md-row-menu" title={title} aria-label={title}
            onClick={() => onCreateRoot(action === "menuNewFile" ? "create-file" : "create-dir")}>
            <WorkspaceIcon name={action} />
          </button>;
        })}
        <RowMenu node={{ type: "root", name: rootName }} locale={locale} open={onRowContextMenu} />
      </div>
      {body}
    </>
  );
}
