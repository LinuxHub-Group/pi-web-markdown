import { useEffect, useRef, useState } from "react";
import { FileApiError, fileRequest } from "@/lib/file-api";
import { normalizeFilePathSlashes } from "@/lib/file-paths";
import { label } from "@/lib/ui-labels";
import "@/styles/search.css";

interface SearchProps {
  locale: string;
  root: string;
  revision: number;
  onSelect: (path: string, line: number, query: string) => void;
  onClose: () => void;
}

interface SearchResponse {
  root: string;
  results: { path: string; line: number; snippet: string }[];
  skipped: number;
  truncated: boolean;
}

export function SearchPanel(props: SearchProps) {
  // Never carry the user's search term or hits over to another library.
  return <LibrarySearch key={props.root} {...props} />;
}

function LibrarySearch({ locale, root, revision, onSelect, onClose }: SearchProps) {
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const title = label(locale, "md.searchBody");
  return (
    <section className="md-body-search" role="search" aria-label={title} onKeyDown={(event) => {
      if (composing || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      const target = event.target;
      const first = results.current?.querySelector("button");
      if (!first) return;
      if (target === input.current) {
        if (event.key === "ArrowDown") { event.preventDefault(); first.focus(); }
        if (event.key === "Enter") { event.preventDefault(); first.click(); }
      } else if (target instanceof HTMLButtonElement && results.current?.contains(target)) {
        if (event.key === "ArrowUp") {
          event.preventDefault();
          const previous = target.previousElementSibling;
          if (previous instanceof HTMLButtonElement) previous.focus();
          else input.current?.focus();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          const next = target.nextElementSibling;
          if (next instanceof HTMLButtonElement) next.focus();
        }
      }
    }}>
      <div className="md-search md-body-search-bar">
        <input
          ref={input} autoFocus type="search" value={query} placeholder={title} aria-label={title}
          spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off"
          onChange={event => setQuery(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
        />
        <button type="button" className="md-icon-btn" title={`${label(locale, "md.close")} (Esc)`}
          aria-label={label(locale, "md.close")} onClick={onClose}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M6 18L18 6" />
          </svg>
        </button>
      </div>
      <div className="md-tree-scroll" ref={results}>
        {root && !composing && query.trim() && (
          <SearchResults key={`${revision}:${query}`} locale={locale} root={root} query={query} onSelect={onSelect} />
        )}
      </div>
    </section>
  );
}

function SearchResults({ locale, root, query, onSelect }: Pick<SearchProps, "locale" | "root" | "onSelect"> & { query: string }) {
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState("");
  // Count Unicode scalars like Rust, without expanding a large clipboard paste.
  const tooLong = query.length > 512 || (query.length > 256 && Array.from(query).length > 256);
  useEffect(() => {
    if (tooLong) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query, root });
        const data = await fileRequest<SearchResponse>(`/api/search?${params}`, undefined, signal);
        if (signal.aborted) return;
        if (normalizeFilePathSlashes(data.root) !== normalizeFilePathSlashes(root)) setError("md.searchBodyChanged");
        else setResponse(data);
      } catch (cause) {
        if (!signal.aborted) setError(cause instanceof FileApiError && cause.code === "root_changed"
          ? "md.searchBodyChanged" : "md.searchBodyFailed");
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, root, tooLong]);

  if (tooLong || error) return <div role="alert" className="md-tree-note">{label(locale, error || "md.searchBodyLimit")}</div>;
  if (!response) return <div role="status" className="md-tree-note">{label(locale, "md.searchBodyBusy")}</div>;
  const { results, skipped, truncated } = response;
  return (
    <>
      <div className="md-body-search-status" role="status">
        {results.length ? label(locale, "md.searchBodyCount").replace("{n}", String(results.length)) : label(locale, "md.searchBodyEmpty")}
        {skipped > 0 && <div>{label(locale, "md.searchBodySkipped").replace("{n}", String(skipped))}</div>}
        {truncated && <div>{label(locale, "md.searchBodyTruncated")}</div>}
      </div>
      {results.map(({ path, line, snippet }) => {
        const start = snippet.indexOf(query);
        return (
          <button className="md-body-search-hit" key={`${path}:${line}`} type="button" onClick={() => onSelect(path, line, query)}>
            <span className="md-body-search-path">{path}:{line}</span>
            <span>{snippet.slice(0, start)}<mark>{query}</mark>{snippet.slice(start + query.length)}</span>
          </button>
        );
      })}
    </>
  );
}
