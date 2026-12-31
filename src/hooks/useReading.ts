import { useCallback, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { splitMarkdownMetadata } from "@/lib/frontmatter";
import { revealSection } from "@/lib/preview-window";
import { locateSource, pathKey, readHeadings, ReadingHistory, sourceBlock, type Heading, type Visit } from "@/lib/reading";
import type { ViewMode } from "@/types";

interface ReadingOptions {
  viewerRef: RefObject<HTMLElement | null>;
  abs: string;
  root: string;
  content: string;
  mode: ViewMode;
  ready: boolean;
  openAbs: (abs: string) => void;
}

const STORAGE_KEY = "pi-md:reading-v1";

// Measure the wrapped prefix with the same font and inner width; never edit/focus the real textarea.
function revealSource(editor: HTMLTextAreaElement, start: number, end: number) {
  const mirror = editor.cloneNode(false) as HTMLTextAreaElement;
  const css = getComputedStyle(editor);
  Object.assign(mirror.style, {
    position: "absolute", visibility: "hidden", overflow: "hidden", height: "0", minHeight: "0",
    width: `${editor.clientWidth}px`, padding: css.padding,
  });
  mirror.value = editor.value.slice(0, start) + "\u200b";
  editor.after(mirror);
  const top = mirror.scrollHeight - parseFloat(css.paddingBottom) - parseFloat(css.lineHeight);
  mirror.remove();
  editor.setSelectionRange(start, end);
  editor.scrollTop = top - editor.clientHeight / 3;
}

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
  const editor = viewer.querySelector<HTMLTextAreaElement>("textarea.md-editor");
  function capture(visit: Visit) {
    if (!editor || preview !== viewer) visit.preview = preview.scrollTop;
    if (editor) visit.source = editor.scrollTop;
  }
  function restore(visit: Visit, content: string) {
    const target = visit.target;
    CSS.highlights?.delete("pi-md-hit");
    preview.scrollLeft = 0;
    if (target) {
      const { line, start, end } = locateSource(editor?.value ?? content, target.line, target.query);
      const find = () => sourceBlock(preview.querySelectorAll<HTMLElement>("[data-source-line]"), line);
      const position = (block?: HTMLElement) => {
        preview.scrollTop = block
          ? preview.scrollTop + previewTop(block, line, target.query) - preview.getBoundingClientRect().top - 20
          : 0;
      };
      if (editor) revealSource(editor, start, end);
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
  return { preview, editor, capture, restore };
}

export function useReading({ viewerRef, abs, root, content, mode, ready, openAbs }: ReadingOptions) {
  const [history] = useState(() => {
    try { return new ReadingHistory(window.localStorage.getItem(STORAGE_KEY)); }
    catch { return new ReadingHistory(); }
  });
  const [flags, setFlags] = useState({ canBack: false, canForward: false });
  const sync = useCallback(() => {
    const { canBack, canForward } = history;
    setFlags(old => old.canBack === canBack && old.canForward === canForward ? old : { canBack, canForward });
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
    view.editor?.addEventListener("scroll", capture);
    window.addEventListener("pagehide", sync);
    return () => {
      CSS.highlights?.delete("pi-md-hit");
      view.preview.removeEventListener("scroll", capture);
      view.editor?.removeEventListener("scroll", capture);
      window.removeEventListener("pagehide", sync);
    };
    // Live reloads and ordinary edits must not reset the scroll position.
  }, [abs, root, ready, mode, history, sync, viewerRef]);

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
    return () => cached ??= ready && /\.(md|markdown|mdown|mkd|mdx)$/i.test(abs)
      ? readHeadings(content, splitMarkdownMetadata(content).body) : [];
  }, [abs, ready, content]);

  return {
    ...flags,
    getHeadings: outline,
    back() { if (history.canBack) navigate(() => history.move("back")); },
    forward() { if (history.canForward) navigate(() => history.move("forward")); },
    jump(path: string, line: number, query?: string) {
      if (path) navigate(() => history.visit(path, { line, query }));
    },
    rename: useCallback((from: string, to: string) => { history.rename(from, to); sync(); }, [history, sync]),
    forget: useCallback((path: string) => { history.forget(path); sync(); }, [history, sync]),
  };
}
