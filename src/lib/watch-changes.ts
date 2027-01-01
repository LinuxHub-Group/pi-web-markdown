import { joinFilePath, pathKey } from "./file-paths.ts";

/** Batch by path, not by the last event. An unknown path supersedes all hints. */
export class WatchChanges {
  private paths = new Set<string>();
  private structure = false;
  private all = false;

  add(data?: string) {
    if (this.all) return;
    try {
      const event = data && JSON.parse(data);
      if (!Array.isArray(event?.paths) || !event.paths.length) { this.all = true; return; }
      // Older servers did not distinguish writes from renames.
      this.structure ||= event.structure !== false;
      for (const path of event.paths) {
        if (typeof path !== "string" || /[\\\0]|(?:^|\/)\.{0,2}(?:\/|$)/.test(path)) {
          this.all = true;
          return;
        }
        this.paths.add(path);
        if (this.paths.size > 1024) { this.all = true; return; }
      }
    } catch { this.all = true; }
  }

  plan(root: string) {
    const all = this.all || !root;
    const paths = [...this.paths];
    const keys = new Set(paths.map(path => pathKey(joinFilePath(root, path))));
    const structure = this.structure;
    return {
      // null means reconcile the entire tree; [] means no directory changed.
      tree: all ? null : structure ? paths : [],
      search: all || structure || paths.some(path => /(?:^|[/.])(?:md|markdown|mdown|mkd|mdx)$/i.test(path)),
      affects(key: string) {
        if (all || keys.has(key)) return true;
        if (!structure) return false;
        // A removed/renamed directory covers all its open descendants.
        for (let slash = key.lastIndexOf("/"); slash > 0; slash = key.lastIndexOf("/", slash - 1)) {
          if (keys.has(key.slice(0, slash))) return true;
        }
        return false;
      },
    };
  }
}
