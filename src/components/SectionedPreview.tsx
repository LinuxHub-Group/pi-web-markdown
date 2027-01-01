import { memo, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { markdownPreviewRemarkPlugins, markdownUrlTransform, preparePreviewSection } from "@/lib/markdown";
import type { PreviewSection } from "@/lib/preview-sections";
import { observeSections, registerSection } from "@/lib/preview-window";

// Offscreen sections keep one escaped text node for Find and cross-section
// selection, but no Markdown AST, Prism tokens or table cell components.
const Section = memo(function Section({ text, offset, lines, first, components }: PreviewSection & {
  first: boolean;
  components: Components;
}) {
  // null = rendered, 0 = not yet measured, positive = last rendered height.
  const [height, setHeight] = useState<number | null>(first ? null : 0);
  const ref = useRef<HTMLDivElement>(null);
  const jump = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    const node = ref.current!;
    const unregister = registerSection(node, {
      show(after) {
        if (after) jump.current = after;
        setHeight(null);
      },
      hide() {
        if (!jump.current) setHeight(node.getBoundingClientRect().height);
      },
    });
    if (height === null && jump.current) {
      const after = jump.current;
      jump.current = undefined;
      after();
    }
    return unregister;
  }, [height]);

  const estimate = Math.max(1, lines, Math.ceil(text.length / 60));
  const preview = height === null ? preparePreviewSection(text, offset) : null;
  return (
    <div ref={ref} className="md-preview-section" data-source-line={offset + 1}
      data-preview-pending={preview ? undefined : ""}
      style={preview ? undefined : { height: height || `${estimate}lh` }}>
      {preview ? <ReactMarkdown remarkPlugins={markdownPreviewRemarkPlugins} rehypePlugins={preview.plugins}
        urlTransform={markdownUrlTransform} components={components}>{preview.text}</ReactMarkdown> : text}
    </div>
  );
});

export function SectionedPreview({ sections, components }: { sections: PreviewSection[]; components: Components }) {
  const root = useRef<HTMLDivElement>(null);
  // Index keys keep the same observed nodes until the section count changes.
  // Preserve pending frames and selection/focus holds across ordinary edits.
  useLayoutEffect(() => observeSections(root.current!), [sections.length]);
  return (
    <div className="md-preview-sections" ref={root}>
      {sections.map((section, i) => <Section key={i} {...section} first={i === 0} components={components} />)}
    </div>
  );
}
