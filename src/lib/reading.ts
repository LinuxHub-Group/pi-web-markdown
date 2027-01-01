import type { Nodes } from "mdast";
import type { DocumentText } from "./documents";
import { unified } from "unified";
import remarkParse from "remark-parse";
import { markdownPreviewRemarkPlugins, preparePreview, preparePreviewSection } from "./markdown.ts";
import { splitMarkdownBlocks } from "./markdown-blocks.ts";
import { lineBreaks, SECTION_THRESHOLD } from "./preview-sections.ts";

export interface Heading {
  depth: number;
  line: number;
  text: string;
}

const parser = unified().use(remarkParse).use(markdownPreviewRemarkPlugins ?? []);

function headingText(node: Nodes): string {
  if (node.type === "html") return "";
  if ("children" in node) return node.children.map(headingText).join("");
  if ("alt" in node) return node.alt ?? "";
  return "value" in node ? node.value : " ";
}

/** Match preview parsing, then translate math expansions and metadata back to original source lines. */
export function readHeadings(source: string, body: string): Heading[] {
  if (body.length < SECTION_THRESHOLD) return parseHeadings(preparePreview(source, body));

  // Do not create a document-sized table/code AST just to open the outline.
  // Only unformatted ATX headings take the fast path. Parse ambiguous blocks
  // (including setext, nested headings and fenced examples) with the usual parser.
  const headings: Heading[] = [];
  let offset = lineBreaks(source.slice(0, source.length - body.length));
  for (const block of splitMarkdownBlocks(body)) {
    const simple = /^ {0,3}(#{1,6})[ \t]+([\p{L}\p{N}\p{M} .:：、，-]+)$/u.exec(block.trimEnd());
    if (simple && simple[2].trim()) {
      headings.push({ depth: simple[1].length, line: offset + 1, text: simple[2].trim().replace(/\s+/g, " ") });
    } else if (/(?:^|[> \t-])#{1,6}(?:[ \t]|$)|^[> \t]*(?:=+|-+)[ \t]*$/m.test(block)) {
      for (const heading of parseHeadings(preparePreviewSection(block, offset))) headings.push(heading);
    }
    offset += lineBreaks(block);
  }
  return headings;
}

function parseHeadings({ text, sourceLine }: ReturnType<typeof preparePreview>) {
  const headings: Heading[] = [];
  function visit(node: Nodes) {
    if (node.type === "heading" && node.position) {
      const text = headingText(node).replace(/\s+/g, " ").trim();
      if (text) headings.push({ depth: node.depth, line: sourceLine(node.position.start.line), text });
    } else if ("children" in node) node.children.forEach(visit);
  }
  visit(parser.parse(text));
  return headings;
}

/** LF-normalized UTF-16 offsets. A virtual document already has a line index. */
export function locateSource(source: DocumentText, line: number, query = "") {
  if (typeof source !== "string") {
    const requested = Math.min(source.lines, Math.max(1, Math.trunc(line) || 1));
    const row = source.line(requested);
    const column = row.text.indexOf(query);
    if (column >= 0) return { line: requested, start: row.from + column, end: row.from + column + query.length };
    // An edited draft moved the hit. Use the same nearest-match fallback as a string snapshot.
    return locateSource(source.toString(), requested, query);
  }
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const requested = Math.min(lines.length, Math.max(1, Math.trunc(line) || 1)) - 1;
  let index = requested;
  if (query && !lines[index].includes(query)) {
    // Search uses case-sensitive literals, not a pattern or a case-folded string.
    for (let d = 1; d < lines.length; d++) {
      if (lines[requested - d]?.includes(query)) { index = requested - d; break; }
      if (lines[requested + d]?.includes(query)) { index = requested + d; break; }
    }
  }
  const column = lines[index].indexOf(query);
  let start = Math.max(column, 0);
  for (let i = 0; i < index; i++) start += lines[i].length + 1;
  return { line: index + 1, start, end: start + (column === -1 ? 0 : query.length) };
}

/** Source order can differ from DOM order (footnotes). On ties prefer the nested block. */
export function sourceBlock<T extends { dataset: { sourceLine?: string } }>(blocks: Iterable<T>, line: number): T | undefined {
  let best: T | undefined;
  let before = 0;
  for (const block of blocks) {
    const start = Number(block.dataset.sourceLine);
    if (start > 0 && start <= line && start >= before) {
      best = block;
      before = start;
    }
  }
  return best;
}

export function pathKey(path: string) {
  return /^(?:[a-z]:|\\\\|\/\/)/i.test(path) ? path.replaceAll("\\", "/").toLowerCase() : path;
}

function within(path: string, parent: string) {
  const key = pathKey(path);
  const root = pathKey(parent).replace(/\/+$/, "");
  return key === root || key.startsWith(`${root}/`);
}

interface Position {
  abs: string;
  preview: number;
  source: number;
}

export interface Visit extends Position {
  target?: { line: number; query?: string };
}

type Saved = Position & { root: string };
const LIMIT = 100;

/** Visits are snapshots, not pointers to the last position of a file. Only offsets persist. */
export class ReadingHistory {
  private root = "";
  private positions: Saved[] = [];
  private past: Visit[] = [];
  private future: Visit[] = [];
  current?: Visit;

  constructor(stored: string | null = null) {
    if (!stored) return;
    try {
      const rows = JSON.parse(stored);
      if (Array.isArray(rows)) this.positions = rows.slice(-LIMIT).filter(row =>
        typeof row?.root === "string" && typeof row.abs === "string" &&
        Number.isFinite(row.preview) && row.preview >= 0 && Number.isFinite(row.source) && row.source >= 0);
    } catch { /* Ignore a damaged cache. */ }
  }

  get canBack() { return this.past.length > 0; }
  get canForward() { return this.future.length > 0; }

  private remember() {
    if (!this.current || this.current.target) return;
    const { abs, preview, source } = this.current;
    const key = pathKey(abs);
    this.positions = this.positions.filter(p => p.root !== this.root || pathKey(p.abs) !== key);
    this.positions.push({ root: this.root, abs, preview, source });
    if (this.positions.length > LIMIT) this.positions.shift();
  }

  serialize() {
    this.remember();
    return JSON.stringify(this.positions);
  }

  /** React may commit the placeholder first and the rendered file later. Keep the intent until ready. */
  activate(root: string, abs: string) {
    if (pathKey(root) !== this.root) {
      this.remember();
      this.root = pathKey(root);
      this.past = [];
      this.future = [];
      this.current = undefined;
    }
    if (pathKey(this.current?.abs ?? "") !== pathKey(abs)) this.visit(abs);
  }

  visit(abs: string, target?: Visit["target"]) {
    this.remember();
    const prev = this.current;
    const key = pathKey(abs);
    // A standalone tab can survive a library switch. Don't import its visits into the new library.
    if (prev && this.root && pathKey(prev.abs) !== key && !within(prev.abs, this.root)) {
      this.past = [];
    } else if (prev && !prev.target) {
      this.past.push(prev);
      if (this.past.length > LIMIT) this.past.shift();
    } else if (key && pathKey(this.past.at(-1)?.abs ?? "") === key) {
      // Closing/deleting the active file may reactivate its immediate predecessor.
      this.past.pop();
    }
    this.future = [];
    const saved = this.positions.find(p => p.root === this.root && pathKey(p.abs) === key);
    this.current = abs ? { abs, preview: saved?.preview ?? 0, source: saved?.source ?? 0, target } : undefined;
  }

  move(direction: "back" | "forward") {
    const [from, to] = direction === "back" ? [this.past, this.future] : [this.future, this.past];
    const next = from.pop();
    if (!next) return;
    this.remember();
    if (this.current && !this.current.target) to.push(this.current);
    this.current = next;
  }

  rename(from: string, to: string) {
    const remap = (p: Position) => {
      if (within(p.abs, from)) p.abs = to + p.abs.slice(from.length);
    };
    this.positions.forEach(p => { if (p.root === this.root) remap(p); });
    this.past.forEach(remap);
    this.future.forEach(remap);
    if (this.current) remap(this.current);
  }

  forget(abs: string) {
    const keep = (p: Position) => !within(p.abs, abs);
    this.positions = this.positions.filter(p => p.root !== this.root || keep(p));
    this.past = this.past.filter(keep);
    this.future = this.future.filter(keep);
    if (this.current && !keep(this.current)) this.current = undefined;
  }
}
