import type { TreeNode } from "@/types";

export interface TreeRow {
  node: TreeNode;
  depth: number;
  open: boolean;
}

/** Server results are already filtered. Keep even partial branches and their ancestors. */
export function flattenTree(entries: TreeNode[], expanded: ReadonlySet<string>, filtering: boolean) {
  const rows: TreeRow[] = [];
  const indexByPath = new Map<string, number>();
  let firstFile = -1;
  function visit(nodes: TreeNode[], depth: number) {
    // Files precede directories at each level; preserve server order within each group.
    for (const node of nodes) {
      if (node.type !== "file") continue;
      if (firstFile < 0) firstFile = rows.length;
      indexByPath.set(node.path, rows.length);
      rows.push({ node, depth, open: false });
    }
    for (const node of nodes) {
      if (node.type !== "dir") continue;
      const open = filtering || expanded.has(node.path);
      indexByPath.set(node.path, rows.length);
      rows.push({ node, depth, open });
      if (open && node.children) visit(node.children, depth + 1);
    }
  }
  visit(entries, 1);
  return { rows, indexByPath, firstFile };
}

export const TREE_WINDOW_THRESHOLD = 200;
const OVERSCAN = 10;

/** Map viewport pixels relative to the list (not the scroll container) to [start, end).
 * Tall rows stay mounted in normal flow; corrections are in DOM order. */
export function treeWindow(count: number, top: number, height: number, rowHeight: number,
  measured: { index: number; height: number }[] = []) {
  if (count <= TREE_WINDOW_THRESHOLD) return { start: 0, end: count };
  if (rowHeight <= 0 || height <= 0) return { start: 0, end: OVERSCAN * 2 };
  function indexAt(y: number) {
    for (const row of measured) {
      const start = row.index * rowHeight;
      if (y < start) break;
      if (y < start + row.height) return row.index;
      y -= row.height - rowHeight;
    }
    return Math.floor(y / rowHeight);
  }
  const start = Math.max(0, Math.min(count, indexAt(top)) - OVERSCAN);
  const end = Math.min(count, Math.max(0, indexAt(top + height)) + 1 + OVERSCAN);
  return { start, end };
}

/** Include isolated interactive rows without filling the distance to the viewport. */
export function treeIndices(start: number, end: number, pinned: Iterable<number>) {
  const indices = new Set(pinned);
  for (let i = start; i < end; i++) indices.add(i);
  return [...indices].sort((a, b) => a - b);
}
