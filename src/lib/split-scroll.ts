// Fractional, one-based source lines preserve progress through wrapped paragraphs.
export interface SourceLines {
  readonly scrollDOM: HTMLElement;
  readonly lines: number;
  lineAtTop(): number;
  topForLine(line: number): number;
}

function preceding(count: number, value: number, at: (index: number) => number) {
  let lo = -1, hi = count;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (at(mid) <= value) lo = mid;
    else hi = mid;
  }
  return lo;
}

function fraction(value: number, start: number, end: number) {
  return end > start ? Math.max(0, Math.min(1, (value - start) / (end - start))) : 0;
}

// Map the preview's current top to a line, or a requested line to scrollTop.
// Narrow the search to one section before looking at its rendered blocks. A
// pending section's outer bounds give a first estimate without forcing a render.
export function previewPosition(preview: HTMLElement, lines: number, line?: number) {
  const origin = preview.getBoundingClientRect().top - preview.scrollTop;
  const top = (node: Element) => node.getBoundingClientRect().top - origin;
  const start = (node: HTMLElement) => Number(node.dataset.sourceLine);
  const value = line ?? preview.scrollTop;
  const coordinate = line === undefined ? top : start;
  let container: HTMLElement | null = preview;
  let first = 1, last = lines + 1, y = 0, bottom = preview.scrollHeight;
  const sections = preview.querySelector<HTMLElement>(".md-preview-sections")?.children;
  if (sections?.length) {
    const index = preceding(sections.length, value, i => coordinate(sections[i] as HTMLElement));
    if (index >= 0) {
      container = sections[index] as HTMLElement;
      first = start(container);
      last = index + 1 < sections.length ? start(sections[index + 1] as HTMLElement) : last;
      y = top(container);
      bottom = container.getBoundingClientRect().bottom - origin;
    } else {
      container = null;
      last = start(sections[0] as HTMLElement);
      bottom = top(sections[0]);
    }
  }
  if (container) {
    const blocks = container.querySelectorAll<HTMLElement>("[data-source-line]");
    const index = preceding(blocks.length, value, i => coordinate(blocks[i]));
    const block = blocks[index], next = blocks[index + 1];
    if (next) { last = start(next); bottom = top(next); }
    if (block) {
      first = start(block);
      y = top(block);
      // The gap between paragraphs usually represents an empty source line.
      // Don't spread that line over half of a long, soft-wrapped paragraph.
      const after = Number(block.dataset.sourceEnd ?? first) + 1;
      const edge = block.getBoundingClientRect().bottom - origin;
      if (after < last && edge > y && edge < bottom) {
        if (value < (line === undefined ? edge : after)) { last = after; bottom = edge; }
        else { first = after; y = edge; }
      }
    }
  }
  return line === undefined
    ? first + fraction(value, y, bottom) * Math.max(0, last - first)
    : y + fraction(value, first, last) * Math.max(0, bottom - y);
}

// Preserve the two scroll limits even when the last screenful has a different
// number of source lines after switching panes or changing the column width.
export type ReadingAnchor = { line: number | "start" | "end"; lines: number };

export function readAnchor(preview: HTMLElement | null, source: SourceLines | null, lines: number): ReadingAnchor {
  const pane = source?.scrollDOM ?? preview;
  if (!pane || pane.scrollTop <= 1) return { line: "start", lines };
  if (pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 1) return { line: "end", lines };
  return { line: source ? source.lineAtTop() : previewPosition(pane, lines), lines };
}

export function applyAnchor({ line, lines }: ReadingAnchor, preview: HTMLElement | null, source: SourceLines | null) {
  function align(pane: HTMLElement, position: (line: number) => number) {
    const max = Math.max(0, pane.scrollHeight - pane.clientHeight);
    const top = line === "start" ? 0 : line === "end" ? max : Math.max(0, Math.min(position(line), max));
    if (Math.abs(pane.scrollTop - top) > 1) pane.scrollTop = top;
  }
  if (preview) align(preview, value => previewPosition(preview, lines, value));
  if (source) align(source.scrollDOM, value => source.topForLine(value));
}

/** Only an explicit gesture takes control. Scroll events from the follower,
 * history restoration and lazy section layout must never start a feedback loop. */
export function linkSplitScroll(preview: HTMLElement, source: HTMLElement, virtual: { readonly mapping: SourceLines | null }) {
  const controller = new AbortController();
  const options = { capture: true, passive: true, signal: controller.signal };
  let leader: HTMLElement | null = null;
  let lastMoved = preview;
  let timer: ReturnType<typeof setTimeout> | undefined, idle: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  function cancel() {
    clearTimeout(timer);
    clearTimeout(idle);
    timer = idle = undefined;
    leader = null;
  }
  function anchor(lines: number) {
    return readAnchor(preview, lastMoved === source ? virtual.mapping : null, lines);
  }
  function align() {
    timer = undefined;
    const mapping = virtual.mapping;
    if (!leader || !mapping) return;
    const position = anchor(mapping.lines);
    if (leader === preview) applyAnchor(position, null, mapping);
    else applyAnchor(position, preview, null);
  }
  for (const pane of [preview, source]) {
    const scroller = () => pane === source ? virtual.mapping?.scrollDOM : pane;
    const takeControl = () => {
      if (leader === pane) return;
      cancel();
      leader = pane;
      last = scroller()?.scrollTop ?? 0;
      // A click or a wheel gesture at the boundary might not scroll at all.
      idle = setTimeout(cancel, 500);
    };
    pane.addEventListener("wheel", takeControl, options);
    pane.addEventListener("pointerdown", takeControl, options);
    if (pane === source) pane.addEventListener("beforeinput", takeControl, options);
    pane.addEventListener("pointermove", event => {
      if (!leader && event.buttons === 1) takeControl();
    }, options);
    pane.addEventListener("keydown", event => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key)) takeControl();
    }, options);
    pane.addEventListener("scroll", event => {
      if (pane !== leader) return;
      const node = scroller();
      if (!node || event.target !== node || last === node.scrollTop) return;
      lastMoved = pane;
      last = node.scrollTop;
      if (timer === undefined) timer = setTimeout(align, 100);
      clearTimeout(idle);
      // One correction after the newly visible preview section / CM lines settle.
      idle = setTimeout(() => { align(); cancel(); }, 300);
    }, options);
  }
  return { anchor, cancel, destroy() { cancel(); controller.abort(); } };
}
