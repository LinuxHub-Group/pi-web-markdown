import { Fragment, memo, useMemo, type ReactNode } from "react";
import type { RootContent } from "hast";
import { refractor } from "refractor/core";
import { needsSafeWrap } from "@/lib/notes";
import { usePrismLanguage } from "@/hooks/usePrismLanguages";
import "@/styles/readonly.css";

// Bound both Prism's synchronous work and the size of the gutter. Minified
// files can be expensive even when they contain only one line.
const MAX_CHARS = 64 * 1024;
const MAX_LINES = 4096;
const MAX_LINE_LENGTH = 4096;

function countLines(text: string) {
  if (text.length > MAX_CHARS) return 0;
  const lines = text.split("\n", MAX_LINES + 1);
  return lines.length > MAX_LINES || lines.some(line => line.length > MAX_LINE_LENGTH) ? 0 : lines.length;
}

function highlight(text: string, language?: string): RootContent[] {
  if (language && refractor.registered(language)) {
    try {
      return refractor.highlight(text, language).children;
    } catch { /* Keep the plain source available. */ }
  }
  return [{ type: "text", value: text }];
}

// Insert an empty inline marker at each real line start, even inside nested
// multiline tokens. Keep literal LFs for selection, copy and Find, without
// inserting whitespace or running Prism separately for each line.
function source(nodes: RootContent[], markers: boolean) {
  let line = 0;
  const marker = () => <span aria-hidden="true" data-line={++line} />;
  function tokens(children: RootContent[]): ReactNode {
    return children.map((node, index) => {
      if (node.type === "text") {
        if (!markers || !node.value.includes("\n")) return node.value;
        return node.value.split("\n").map((part, i) => i === 0 ? part : (
          <Fragment key={i}>{"\n"}{marker()}{part}</Fragment>
        ));
      }
      if (node.type !== "element") return null;
      // Never interpret source as HTML or apply token names as CSS classes.
      const names = node.properties.className;
      return <span key={index} data-token={Array.isArray(names) ? names.join(" ") : names}>{tokens(node.children)}</span>;
    });
  }
  return <>{markers && marker()}{tokens(nodes)}</>;
}

interface SourceProps {
  content: string;
  language: string;
  wrapLines?: boolean;
}

export const ReadOnlySource = memo(function ReadOnlySource({ content, language, wrapLines }: SourceProps) {
  const text = useMemo(() => content.replace(/\r\n?/g, "\n"), [content]);
  const count = useMemo(() => countLines(text), [text]);
  const lang = count && language !== "text" ? language : undefined;
  const ready = usePrismLanguage(lang);
  const nodes = useMemo(() => highlight(text, ready ? lang : undefined), [text, ready, lang]);
  const wrap = (wrapLines ?? !count) || needsSafeWrap(text);
  const markers = wrap && count > 0;
  const numbers = !wrap && count ? Array.from({ length: count }, (_, i) => i + 1).join("\n") : null;

  return (
    <pre className="md-readonly-source" data-wrap={wrap} dir="ltr" tabIndex={0}>
      {numbers && <span className="md-readonly-lines" aria-hidden="true" data-lines={numbers} />}
      <code className={markers ? "md-readonly-numbered" : undefined}>{source(nodes, markers)}</code>
    </pre>
  );
});
