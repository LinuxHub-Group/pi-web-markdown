import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { DirectoryCache } from "@/lib/directory-cache";
import { label } from "@/lib/ui-labels";
import type { TreeNode } from "@/types";

const empty: TreeNode[] = [];

export function useDirectoryTree(root: RefObject<string>, open: RefObject<boolean>, expanded: ReadonlySet<string>,
  query: string, locale: RefObject<string>) {
  const cache = useRef<DirectoryCache | null>(null);
  const [tree, setTree] = useState<TreeNode[]>(empty);
  const [generation, refresh] = useState(0);
  const [treeLoading, setTreeLoading] = useState(open.current);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [results, setResults] = useState<{ query: string; generation: number; entries: TreeNode[]; error?: string }>();
  const failed = useCallback((error: unknown) => `${label(locale.current, "md.treeFailed")}: ${error instanceof Error ? error.message : error}`, [locale]);

  const dispose = useCallback(() => {
    cache.current?.dispose();
    cache.current = null;
  }, []);
  useEffect(() => dispose, [dispose]);
  const resetTree = useCallback(() => {
    dispose();
    setTree(empty);
    setTreeLoading(false);
    setTreeError(null);
    setResults(undefined);
    refresh(value => value + 1);
  }, [dispose]);

  const loadTree = useCallback((paths?: string[]) => {
    if (!root.current || !open.current) return;
    if (cache.current?.root !== root.current) {
      dispose();
      cache.current = new DirectoryCache(root.current);
      setTreeLoading(true);
    } else cache.current.invalidate(paths);
    refresh(value => value + 1);
  }, [root, open, dispose]);

  // A file chosen while restoring an older library must never activate in a new one.
  const initialFile = useCallback(async (...candidates: (string | null)[]) => {
    const source = cache.current;
    if (!source) return;
    try {
      const path = await source.initial(candidates);
      if (source === cache.current) return path;
    } catch (error) {
      if (source === cache.current && !(error instanceof DOMException && error.name === "AbortError")) setTreeError(failed(error));
    }
  }, [failed]);
  const directoryLink = useCallback(async (path: string) => {
    const source = cache.current;
    const entry = await source?.lookup(path).catch(() => undefined);
    return source !== cache.current || entry?.type === "dir";
  }, []);

  useEffect(() => {
    const source = cache.current;
    if (!source) return;
    const job = new AbortController();
    let warning: string | null = null;
    source.visible(expanded, job.signal, error => { warning = failed(error); }).then(entries => {
      if (job.signal.aborted || source !== cache.current) return;
      setTree(entries);
      setTreeError(warning);
      setTreeLoading(false);
    }, error => {
      if (job.signal.aborted || source !== cache.current) return;
      setTreeError(failed(error));
      setTreeLoading(false);
    });
    return () => job.abort();
  }, [generation, expanded, failed]);

  useEffect(() => {
    const source = cache.current;
    if (!source || !query) { setResults(undefined); return; }
    const job = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const entries = await source.names(query, job.signal);
        if (!job.signal.aborted && source === cache.current) setResults({ query, generation, entries });
      } catch (error) {
        if (!job.signal.aborted && source === cache.current) setResults({ query, generation, entries: empty, error: failed(error) });
      }
    }, 120);
    return () => { clearTimeout(timer); job.abort(); };
  }, [query, generation, failed]);

  const match = results?.query === query && results.generation === generation ? results : undefined;
  return { tree, treeLoading, treeError, resetTree, loadTree, initialFile, directoryLink,
    entries: query ? match?.entries ?? empty : tree,
    loading: query ? !match : treeLoading,
    error: query ? match?.error ?? null : treeError };
}
