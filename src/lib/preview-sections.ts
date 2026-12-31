import { splitMarkdownBlocks } from "./markdown-blocks.ts";

export interface PreviewSection {
  text: string;
  /** Number of original source lines before this section, including frontmatter. */
  offset: number;
  lines: number;
}

// Token-dense tables are much more expensive than plain prose of the same size.
// Use both budgets, but never cut a block to meet one.
export const SECTION_THRESHOLD = 128 * 1024;
const MAX_CHARS = 8192;
const MAX_LINES = 240;

export function lineBreaks(text: string): number {
  let count = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) count++;
  return count;
}

export function previewSections(source: string, body: string): PreviewSection[] {
  if (body.length < SECTION_THRESHOLD) return [];
  const blocks = splitMarkdownBlocks(body);
  if (blocks.length < 2) return [];
  const sections: PreviewSection[] = [];
  let offset = lineBreaks(source.slice(0, source.length - body.length));
  let start = 0;
  let end = 0;
  let lines = 0;
  function finish() {
    sections.push({ text: body.slice(start, end), offset, lines });
    start = end;
    offset += lines;
    lines = 0;
  }
  for (const block of blocks) {
    const count = lineBreaks(block);
    if (end > start && (lines + count > MAX_LINES || end - start + block.length > MAX_CHARS)) finish();
    end += block.length;
    lines += count;
  }
  finish();
  return sections.length > 1 ? sections : [];
}
