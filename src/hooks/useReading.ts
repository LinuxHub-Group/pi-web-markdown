import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { applyAnchor, linkSplitScroll, readAnchor, type ReadingAnchor } from "@/lib/split-scroll";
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

// A mode change reflows both columns. Recheck once after lazy sections and CM
// have measured, but never override a newer gesture, search jump or tab change.
function resumePosition(viewer: HTMLElement, view: ReturnType<typeof panes>, visit: Visit, anchor: ReadingAnchor) {
  const controller = new AbortController();
  const { signal } = controller;
  const preview = view.source && view.preview === viewer ? null : view.preview;
  const align = () => {
    applyAnchor(anchor, preview, view.editor?.mapping ?? null);
    view.capture(visit);
  };
  let timer: ReturnType<typeof setTimeout>;
  const settle = () => {
    align();
    timer = setTimeout(() => { align(); controller.abort(); }, 300);
  };
  signal.addEventListener("abort", () => clearTimeout(timer));
  for (const event of ["wheel", "pointerdown", "keydown", "beforeinput"]) {
    viewer.addEventListener(event, () => controller.abort(), { capture: true, passive: true, signal });
  }
  if (preview !== viewer) viewer.scrollTop = 0;
  if (view.source && !view.editor?.mapping) {
    align();
    view.source.addEventListener("md-editor-ready", settle, { once: true, signal });
  } else settle();
  return { anchor, controller };
}

export function useReading({ viewerRef, documentId, abs, root, content, mode, ready, openAbs }: ReadingOptions) {
  const linked = useRef<ReturnType<typeof linkSplitScroll> | null>(null);
  const pending = useRef<{ visit: Visit; anchor: ReadingAnchor; mode: ViewMode } | null>(null);
  const resuming = useRef<ReturnType<typeof resumePosition> | null>(null);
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
    const transfer = pending.current;
    pending.current = null;
    if (!viewer || !ready || !history.current) { sync(); return; }
    const view = panes(viewer);
    if (transfer?.visit === history.current && transfer.mode === mode && !history.current.target) {
      resuming.current = resumePosition(viewer, view, history.current, transfer.anchor);
    } else view.restore(history.current, content);
    if (mode === "split" && view.source && view.editor && view.preview !== viewer) {
      linked.current = linkSplitScroll(view.preview, view.source, view.editor);
    }
    sync();
    // Cache during scroll, not during cleanup: React may already have replaced the old DOM by then.
    const capture = () => { if (history.current) view.capture(history.current); };
    view.preview.addEventListener("scroll", capture);
    // CodeMirror's scrolling element is mounted asynchronously inside the host.
    view.source?.addEventListener("scroll", capture, true);
    window.addEventListener("pagehide", sync);
    return () => {
      resuming.current?.controller.abort();
      resuming.current = null;
      linked.current?.destroy();
      linked.current = null;
      CSS.highlights?.delete("pi-md-hit");
      view.preview.removeEventListener("scroll", capture);
      view.source?.removeEventListener("scroll", capture, true);
      window.removeEventListener("pagehide", sync);
    };
    // Live reloads and ordinary edits must not reset the scroll position.
  }, [abs, documentId, root, ready, mode, history, sync, viewerRef]);

  function prepareModeChange(next: ViewMode, lines: number) {
    const viewer = viewerRef.current;
    if (!ready || !viewer || !history.current || next === mode) return;
    // Read the old DOM synchronously, before React replaces it. In split mode
    // use the last pane the user scrolled even if the follower is still waiting.
    const view = panes(viewer);
    const current = resuming.current;
    const anchor = current && !current.controller.signal.aborted ? current.anchor
      : linked.current?.anchor(lines) ?? readAnchor(view.preview, view.editor?.mapping ?? null, lines);
    pending.current = { visit: history.current, mode: next, anchor };
    linked.current?.cancel();
    current?.controller.abort();
  }

  function navigate(move: () => void) {
    pending.current = null;
    resuming.current?.controller.abort();
    linked.current?.cancel();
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
    prepareModeChange,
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
