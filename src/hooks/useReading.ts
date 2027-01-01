import { useCallback, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { splitMarkdownMetadata } from "@/lib/frontmatter";
import { revealSection } from "@/lib/preview-window";
import { locateSource, pathKey, readHeadings, ReadingHistory, sourceBlock, type Heading, type Visit } from "@/lib/reading";
import type { ViewMode } from "@/types";
import { documentString, type DocumentText } from "@/lib/documents";
import { virtualSources } from "@/components/VirtualEditor";

interface ReadingOptions {
  viewerRef: RefObject<HTMLElement | null>;
  documentId: string | undefined;
  abs: string;
  root: string;
  content: DocumentText;
  mode: ViewMode;
  ready: boolean;
  openAbs: (abs: string) => void;
}

const STORAGE_KEY = "pi-md:reading-v1";

// A single Markdown block can span many screenfuls of source or wrapped prose.
function previewTop(block: HTMLElement, line: number, query?: string) {
  const offset = line - Number(block.dataset.sourceLine);
  const row = block.querySelector(`.markdown-code-line-number[data-line-number="${offset}"]`);
  if (query) {
    const walker = document.createTreeWalker(row?.parentElement ?? block, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.nodeValue?.indexOf(query) ?? -1;
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + query.length);
      if (!range.getClientRects().length) continue;
      if (typeof Highlight !== "undefined" && CSS.highlights) {
        CSS.highlights.set("pi-md-hit", new Highlight(range));
      }
      return range.getBoundingClientRect().top;
    }
  }
  return (row ?? block).getBoundingClientRect().top;
}

function panes(viewer: HTMLElement) {
  const preview = viewer.querySelector<HTMLElement>(".md-split-preview") ?? viewer;
  const host = viewer.querySelector<HTMLElement>(".md-virtual-editor");
  const editor = host && virtualSources.get(host);
  function capture(visit: Visit) {
    if (!editor || preview !== viewer) visit.preview = preview.scrollTop;
    if (editor) visit.source = editor.scrollTop;
  }
  function restore(visit: Visit, content: DocumentText) {
    const target = visit.target;
    CSS.highlights?.delete("pi-md-hit");
    preview.scrollLeft = 0;
    if (target) {
      const { line, start, end } = locateSource(editor?.doc ?? content, target.line, target.query);
      const find = () => sourceBlock(preview.querySelectorAll<HTMLElement>("[data-source-line]"), line);
      const position = (block?: HTMLElement) => {
        preview.scrollTop = block
          ? preview.scrollTop + previewTop(block, line, target.query) - preview.getBoundingClientRect().top - 20
          : 0;
      };
      editor?.reveal(start, end);
      const block = find();
      if (block && revealSection(block, () => {
        position(find());
        capture(visit);
      })) {
        // Until the target commits, keep scroll anchoring near the requested section.
        preview.scrollTop += block.getBoundingClientRect().top - preview.getBoundingClientRect().top;
      } else position(block);
      visit.target = undefined;
    } else {
      preview.scrollTop = editor && preview === viewer ? 0 : visit.preview;
      if (editor) editor.scrollTop = visit.source;
    }
    capture(visit);
  }
  return { preview, source: host, editor, capture, restore };
}

export function useReading({ viewerRef, documentId, abs, root, content, mode, ready, openAbs }: ReadingOptions) {
  const [history] = useState(() => {
    try { return new ReadingHistory(window.localStorage.getItem(STORAGE_KEY)); }
    catch { return new ReadingHistory(); }
  });
  const sync = useCallback(() => {
    try { window.localStorage.setItem(STORAGE_KEY, history.serialize()); } catch { /* Session only. */ }
  }, [history]);

  useLayoutEffect(() => {
    history.activate(root, abs);
    const viewer = viewerRef.current;
    if (!viewer || !ready || !history.current) { sync(); return; }
    const view = panes(viewer);
    view.restore(history.current, content);
    sync();
    // Cache during scroll, not during cleanup: React may already have replaced the old DOM by then.
    const capture = () => { if (history.current) view.capture(history.current); };
    view.preview.addEventListener("scroll", capture);
    // CodeMirror's scrolling element is mounted asynchronously inside the host.
    view.source?.addEventListener("scroll", capture, true);
    window.addEventListener("pagehide", sync);
    return () => {
      CSS.highlights?.delete("pi-md-hit");
      view.preview.removeEventListener("scroll", capture);
      view.source?.removeEventListener("scroll", capture, true);
      window.removeEventListener("pagehide", sync);
    };
    // Live reloads and ordinary edits must not reset the scroll position.
  }, [abs, documentId, root, ready, mode, history, sync, viewerRef]);

  function navigate(move: () => void) {
    const view = ready && viewerRef.current ? panes(viewerRef.current) : null;
    if (history.current) view?.capture(history.current);
    move();
    const visit = history.current;
    if (!visit) return;
    if (pathKey(visit.abs) !== pathKey(abs)) openAbs(visit.abs);
    else view?.restore(visit, content);
    sync();
  }

  // Keep the AST off the typing/rendering path while the sidebar shows the file tree.
  const outline = useMemo(() => {
    let cached: Heading[] | undefined;
    return () => {
      if (!ready || !/\.(md|markdown|mdown|mkd|mdx)$/i.test(abs)) return [];
      if (cached) return cached;
      const text = documentString(content);
      return cached = readHeadings(text, splitMarkdownMetadata(text).body);
    };
  }, [abs, ready, content]);

  return {
    getHeadings: outline,
    focusSource() { if (viewerRef.current) panes(viewerRef.current).editor?.focusWhenReady(); },
    back() { if (history.canBack) navigate(() => history.move("back")); },
    forward() { if (history.canForward) navigate(() => history.move("forward")); },
    jump(path: string, line: number, query?: string) {
      if (path) navigate(() => history.visit(path, { line, query }));
    },
    rename: useCallback((from: string, to: string) => { history.rename(from, to); sync(); }, [history, sync]),
    forget: useCallback((path: string) => { history.forget(path); sync(); }, [history, sync]),
  };
}
