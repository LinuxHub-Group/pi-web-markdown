import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { FolderIcon, getFileIcon } from "./FileIcons";
import { WorkspaceIcon } from "./WorkspaceActions";
import { TabActions, type TabStatus } from "./OpenFiles";
import { flattenTree, TREE_WINDOW_THRESHOLD, treeIndices, treeWindow } from "@/lib/tree-window";
import { label } from "@/lib/ui-labels";
import type { TreeMenuTarget, TreeNode } from "@/types";

interface FilePanelProps {
  entries: TreeNode[];
  expanded: ReadonlySet<string>;
  onToggle: (path: string) => void;
  activePath: string | null;
  onOpen: (path: string) => void;
  filter: string;
  firstFileRef?: RefObject<((open: boolean) => void) | null>;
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

function useTreeWindow(list: RefObject<HTMLDivElement | null>, count: number, pinned: number[]) {
  const [range, setRange] = useState(() => treeWindow(count, 0, 0, 0));
  useLayoutEffect(() => {
    const rows = list.current;
    const scroll = rows?.closest<HTMLElement>(".md-tree-scroll");
    const root = rows?.previousElementSibling;
    if (!rows || !scroll || !root || count <= TREE_WINDOW_THRESHOLD) return;

    const measure = () => {
      const height = scroll.clientHeight;
      if (!height) return; // Hidden sidebar; ResizeObserver will run again when it opens.
      const top = scroll.getBoundingClientRect().top + scroll.clientTop - rows.getBoundingClientRect().top;
      const measured = Array.from(rows.querySelectorAll<HTMLElement>("[data-tree-dirty]"), row => ({
        index: Number(row.dataset.treeIndex), height: row.getBoundingClientRect().height,
      }));
      const next = treeWindow(count, top, height, root.getBoundingClientRect().height, measured);
      setRange(old => old.start === next.start && old.end === next.end ? old : next);
    };

    // OpenFiles can mount, disappear or grow independently of this panel (including a
    // wrapped discard prompt). The root uses the same single-line height as regular rows.
    const sizes = new ResizeObserver(measure);
    const observe = () => {
      sizes.disconnect();
      sizes.observe(scroll);
      sizes.observe(root);
      sizes.observe(rows);
      const open = scroll.querySelector(".md-open-section");
      if (open) sizes.observe(open);
      measure();
    };
    const sections = new MutationObserver(observe);
    sections.observe(scroll, { childList: true });
    scroll.addEventListener("scroll", measure, { passive: true });
    observe();
    return () => {
      sizes.disconnect();
      sections.disconnect();
      scroll.removeEventListener("scroll", measure);
    };
    // A refresh can move tall rows without changing the list's overall height.
  }, [list, count, pinned]);
  return count <= TREE_WINDOW_THRESHOLD ? { start: 0, end: count } : range;
}

function TreeRows({
  entries, expanded, filter, firstFileRef, onToggle, activePath, onOpen, openFiles, onClose, onSave, locale, onRowContextMenu,
}: FilePanelProps) {
  const filtering = !!filter.trim();
  const { rows, firstFile, indexByPath } = useMemo(
    () => flattenTree(entries, expanded, filtering), [entries, expanded, filtering]);
  const list = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const virtual = rows.length > TREE_WINDOW_THRESHOLD;

  // The first row is the destination of ArrowDown from the root. Preserve focus and
  // TabActions' local confirmation state across scrolls without pinning the intervening rows.
  const pinned = useMemo(() => {
    const indices = [0];
    if (virtual) {
      // An early ArrowDown may be replayed in the parent's layout effect.
      // Its destination must already exist, even behind many empty folders.
      if (firstFile >= 0) indices.push(firstFile);
      for (const [path, tab] of Object.entries(openFiles)) {
        const index = indexByPath.get(path);
        if (index !== undefined && tab.dirty) indices.push(index);
      }
    }
    return indices;
  }, [virtual, openFiles, indexByPath, firstFile]);
  const { start, end } = useTreeWindow(list, rows.length, pinned);
  const focusIndex = focused === null ? undefined : indexByPath.get(focused);
  const indices = treeIndices(start, Math.min(rows.length, end), focusIndex === undefined ? pinned : [...pinned, focusIndex]);

  function focusRow(index: number) {
    const selector = `[data-tree-index="${index}"] .md-tree-link`;
    const mounted = list.current?.querySelector<HTMLButtonElement>(selector);
    if (mounted) return mounted.focus();
    // Mount the destination in place, then let native focus scroll it into view.
    flushSync(() => setFocused(rows[index].node.path));
    list.current?.querySelector<HTMLButtonElement>(selector)?.focus();
  }
  useImperativeHandle(firstFileRef, () => (open: boolean) => {
    if (firstFile < 0) return;
    if (open) onOpen(rows[firstFile].node.path);
    else focusRow(firstFile);
  });

  const content: ReactNode[] = [];
  let cursor = 0;
  function gap(until: number) {
    if (until > cursor) content.push(<div key={`gap:${cursor}`} aria-hidden="true"
      style={{ height: `calc(${until - cursor} * var(--md-row))` }} />);
  }
  for (const index of indices) {
    gap(index);
    cursor = index + 1;
    const { node, depth, open } = rows[index];
    const file = node.type === "file";
    const pad = `calc(${file ? 24 : 8}px + ${Math.min(depth, 6)} * var(--md-indent))`;
    const active = file && activePath === node.path;
    const opened = file ? openFiles[node.path] : undefined;
    content.push(
      <div key={`row:${node.path}`} className={`md-tree-row${active ? " is-active" : ""}`}
        title={node.path} data-tree-index={index} data-tree-dirty={opened?.dirty || undefined}
        onFocusCapture={() => setFocused(node.path)}
        onContextMenu={event => {
          event.preventDefault();
          event.stopPropagation();
          onRowContextMenu({ type: node.type, path: node.path, name: node.name }, event.clientX, event.clientY);
        }}>
        <button type="button" className={`md-tree-link${file ? " md-file-link" : ""}`}
          aria-current={active ? "true" : undefined} aria-expanded={file ? undefined : open}
          style={{ paddingLeft: `min(${pad}, 30%)` }} onClick={() => file ? onOpen(node.path) : onToggle(node.path)}
          onKeyDown={event => {
            if (!virtual || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            const next = index + (event.key === "ArrowDown" ? 1 : -1);
            if (next < 0) return; // App moves up to the root and the OpenFiles section.
            event.preventDefault();
            event.stopPropagation();
            if (next < rows.length) focusRow(next);
          }}>
          {file ? getFileIcon(node.name, 16) : <><Chevron open={open} /><FolderIcon size={16} open={open} /></>}
          <span className={`md-tree-name${file ? "" : " is-dir"}`}>{node.name}</span>
        </button>
        <RowMenu node={node} locale={locale} open={onRowContextMenu} />
        {opened && (
          <TabActions {...opened} active={active} name={node.path} locale={locale}
            onSave={() => onSave(node.path)} onClose={() => onClose(node.path)} />
        )}
      </div>,
    );
  }
  gap(rows.length);
  return <div className="md-tree-rows" ref={list}>{content}</div>;
}

export function FilePanel(props: FilePanelProps) {
  const { entries, filter, loading, error, locale, labels, rootName, onRowContextMenu, onCreateRoot } = props;
  const query = filter.trim();
  const [rootCollapsed, setRootCollapsed] = useState(false);
  const rootOpen = !rootCollapsed || query.length > 0;
  let body: ReactNode;
  if (error && entries.length === 0) body = null;
  else if (loading && entries.length === 0) body = <div className="md-tree-note">{labels.loading}</div>;
  else if (!rootOpen) body = null;
  else if (query && entries.length === 0) body = <div className="md-tree-note" role="status">{labels.noMatches}</div>;
  else if (entries.length === 0) body = <div className="md-tree-note">{labels.emptyFolder}</div>;
  else body = <TreeRows {...props} />;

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
      {error && <div className="md-tree-note" role="alert">{error}</div>}
    </>
  );
}
