import type { Heading } from "@/lib/reading";
import { label } from "@/lib/ui-labels";
import "@/styles/reading.css";

interface OutlineProps {
  locale: string;
  embedded?: boolean;
  headings: readonly Heading[];
  onSelect: (line: number) => void;
  onClose: () => void;
}

export function Outline({ locale, embedded, headings, onSelect, onClose }: OutlineProps) {
  const title = label(locale, "md.outline");
  const close = label(locale, "md.close");
  return (
    <nav className="md-tree-scroll md-outline" aria-label={title} onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
    }}>
      {!embedded && <div className="md-side-section-head">
        <span className="md-side-section-title">{title}</span>
        <button type="button" className="md-icon-btn" aria-label={close} title={close} onClick={onClose}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>}
      {!headings.length && <p className="md-tree-note">{label(locale, "md.noHeadings")}</p>}
      {headings.map(({ line, depth, text }) => (
        <button key={line} type="button" className="md-tree-row md-outline-item" title={text}
          style={{ paddingInlineStart: 8 + (depth - 1) * 12 }} onClick={() => onSelect(line)}>
          <span className="md-tree-name">{text}</span>
          <span className="md-tree-meta">{line}</span>
        </button>
      ))}
    </nav>
  );
}
