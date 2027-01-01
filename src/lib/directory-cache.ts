import type { TreeNode } from "../types";
import { fileRequest } from "./file-api.ts";
import { pathKey } from "./file-paths.ts";

type Listing = { root: string; entries: TreeNode[] };
type Read = (url: string, body: undefined, signal: AbortSignal) => Promise<Listing>;

function parent(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

/** One instance per open library. Never merge filtered branches into full listings. */
export class DirectoryCache {
  readonly root: string;
  private request: Read;
  private pages = new Map<string, { controller: AbortController; result: Promise<TreeNode[]> }>();
  private lifetime = new AbortController();

  constructor(root: string, request: Read = fileRequest) {
    this.root = root;
    this.request = request;
  }

  dispose() {
    this.lifetime.abort();
    this.invalidate();
  }

  invalidate(paths?: string[]) {
    const fold = (path: string) => /^(?:[a-z]:|\/\/)/i.test(this.root) ? path.toLowerCase() : path;
    const changed = new Set(paths?.map(fold));
    const parents = new Set([...changed].map(parent));
    for (const [path, page] of this.pages) {
      let key = fold(path);
      // Invalidate the listing containing a changed entry and any cached
      // descendants of that entry (directory deletion or rename).
      if (paths && !parents.has(key)) {
        while (key && !changed.has(key)) key = parent(key);
        if (!key) continue;
      }
      page.controller.abort();
      this.pages.delete(path);
    }
  }

  private async list(endpoint: string, params: Record<string, string>, signal: AbortSignal) {
    this.lifetime.signal.throwIfAborted();
    const query = new URLSearchParams({ root: this.root, ...params });
    const data = await this.request(`/api/${endpoint}?${query}`, undefined, signal);
    signal.throwIfAborted();
    this.lifetime.signal.throwIfAborted();
    if (pathKey(data.root) !== pathKey(this.root)) throw new Error("Folder changed");
    return data.entries;
  }

  names(q: string, signal: AbortSignal) {
    return this.list("names", { q }, signal);
  }

  read(path: string) {
    const cached = this.pages.get(path);
    if (cached) return cached.result;
    const controller = new AbortController();
    const result = this.list("directory", { path }, controller.signal).catch(error => {
      if (this.pages.get(path)?.controller === controller) this.pages.delete(path);
      throw error;
    });
    this.pages.set(path, { controller, result });
    return result;
  }

  async lookup(path: string) {
    if (path.split('/').some(part => !part || part.startsWith('.') || part.includes('\\'))) return undefined;
    return (await this.read(parent(path))).find(item => item.path === path);
  }

  async initial(candidates: (string | null)[]) {
    const entries = await this.read("");
    for (const path of candidates) {
      if (!path) continue;
      // A stale stored path is not permission to open an arbitrary file.
      if ((await this.lookup(path).catch(() => undefined))?.type === "file") return path;
    }
    const files = entries.filter(item => item.type === "file");
    const pick = files.find(item => /^readme\.(md|markdown|mdx|mdown|mkd)$/i.test(item.name))
      ?? files.find(item => /\.(md|markdown|mdx|mdown|mkd)$/i.test(item.name)) ?? files[0];
    if (pick || !entries.length) return pick?.path;
    const first = await this.list("names", { first: "true" }, this.lifetime.signal);
    return first[0]?.path;
  }

  /** Only descend through visible expanded ancestors. Limit parallel requests
   * on session restore and reuse successful siblings when expansion changes. */
  async visible(expanded: ReadonlySet<string>, signal: AbortSignal, onBranchError: (error: unknown) => void) {
    const pages = new Map<string, TreeNode[]>();
    const queue = [""];
    for (let i = 0; i < queue.length;) {
      signal.throwIfAborted();
      const batch = queue.slice(i, i + 6);
      i += batch.length;
      await Promise.all(batch.map(async path => {
        try {
          const entries = await this.read(path);
          pages.set(path, entries);
          for (const item of entries) {
            if (item.type === "dir" && expanded.has(item.path)) queue.push(item.path);
          }
        } catch (error) {
          if (!path) throw error;
          if (!signal.aborted) onBranchError(error);
        }
      }));
    }
    signal.throwIfAborted();
    // Bound recently collapsed listings independently from visible branches.
    for (const path of this.pages.keys()) {
      if (this.pages.size <= pages.size + 32) break;
      if (!pages.has(path)) this.pages.delete(path);
    }
    const attach = (path: string): TreeNode[] => pages.get(path)!.map(item =>
      pages.has(item.path) ? { ...item, children: attach(item.path) } : item);
    return attach("");
  }
}
