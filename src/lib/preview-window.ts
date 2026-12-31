interface SectionHandle {
  show: (after?: () => void) => void;
  hide: () => void;
}

const mounted = new WeakMap<Element, SectionHandle>();

export function registerSection(node: Element, handle: SectionHandle) {
  mounted.set(node, handle);
  return () => { mounted.delete(node); };
}

/** Resolve the exact sanitized block again after React commits the requested section. */
export function revealSection(element: Element, after: () => void): boolean {
  const handle = mounted.get(element);
  if (!handle || !element.hasAttribute("data-preview-pending")) return false;
  handle.show(after);
  return true;
}

// Source can only suggest a section. The actual jump checks the sanitized,
// clobber-prefixed DOM id, never an id synthesized from untrusted text.
export function revealFragment(body: Element, id: string, retry: () => void) {
  for (const part of body.querySelectorAll("[data-preview-pending]")) {
    const text = part.textContent ?? "";
    if (!text.includes(id)) continue;
    for (const match of text.matchAll(/\s(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      if ((match[1] ?? match[2] ?? match[3]) === id && revealSection(part, retry)) return;
    }
  }
}

export function observeSections(container: HTMLElement) {
  const pending = new Set<Element>();
  const held = new Map<Element, boolean>();
  let frame = 0;
  let disposed = false;

  // Replacing either end of a live selection can silently collapse it. Revisit
  // deferred changes on release rather than retaining the entire scroll history.
  function protectedNode(part: Element, visible: boolean) {
    const selection = window.getSelection();
    if (part.contains(document.activeElement) || (selection && !selection.isCollapsed && selection.containsNode(part, true))) {
      held.set(part, visible);
      return true;
    }
    held.delete(part);
    return false;
  }

  // Limit catch-up after scrollbar jumps to one new rich tree per frame.
  function next() {
    const part = pending.values().next().value;
    if (part) {
      pending.delete(part);
      if (!protectedNode(part, true)) mounted.get(part)?.show();
    }
    frame = pending.size ? requestAnimationFrame(next) : 0;
  }
  function schedule(part: Element, visible: boolean) {
    held.delete(part);
    if (visible) {
      pending.add(part);
      if (!frame) frame = requestAnimationFrame(next);
    } else {
      pending.delete(part);
      if (!part.hasAttribute("data-preview-pending") && !protectedNode(part, false)) mounted.get(part)?.hide();
    }
  }
  function release() {
    for (const [part, visible] of held) {
      if (!protectedNode(part, visible)) schedule(part, visible);
    }
  }
  const observer = new IntersectionObserver(entries => {
    if (disposed) return;
    for (const { target, isIntersecting } of entries) schedule(target, isIntersecting);
  }, { root: container.closest(".md-split-preview, .md-viewer"), rootMargin: "1000px 0px" });
  for (const part of container.children) observer.observe(part);
  document.addEventListener("selectionchange", release);
  document.addEventListener("focusin", release);
  return () => {
    disposed = true;
    observer.disconnect();
    cancelAnimationFrame(frame);
    document.removeEventListener("selectionchange", release);
    document.removeEventListener("focusin", release);
  };
}
