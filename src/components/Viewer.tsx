import { type MouseEvent, useMemo, useRef } from "react";
import { pasteIntoEditor } from "@/lib/markdown-paste";
import ReactMarkdown, { type Components } from "react-markdown";
import { FrontmatterCard } from "./FrontmatterCard";
import { CodeBlock, MermaidBlock } from "./MermaidBlock";
import { PlantUmlBlock } from "./PlantUmlBlock";
import { label } from "@/lib/ui-labels";
import { encodeFilePathForApi, getFileDirectory } from "@/lib/file-paths";
import { resolveLocalFileHref, resolveReaderFileLink, shouldOpenLocalFileInApp } from "@/lib/file-links";
import {
  isExternalMarkdownHref,
  jumpToMarkdownFragment,
  markdownPreviewRehypePlugins,
  markdownPreviewRemarkPlugins,
  markdownUrlTransform,
  normalizeDisplayMath,
} from "@/lib/markdown";
import { isPlantUmlLang } from "@/lib/plantuml";
import { splitMarkdownMetadata } from "@/lib/frontmatter";
import type { FilePayload } from "@/types";

interface ViewerProps {
  file: FilePayload;
  mode: "preview" | "source" | "split";
  /** Current text: the saved content, or the unsaved draft while editing. */
  content: string;
  editable: boolean;
  /** Absolute path of the reader's root folder; local links are confined to it. */
  rootDir: string;
  onOpenFile: (target: string) => void;
  onChange: (value: string) => void;
  locale: string;
}

function rawUrl(absPath: string): string {
  return `/api/files/${encodeFilePathForApi(absPath)}?type=read`;
}

/**
 * The document preview: the same ReactMarkdown call FileViewer makes in pi-web
 * (markdownPreviewRemarkPlugins / markdownPreviewRehypePlugins, CodeBlock,
 * MermaidBlock, PlantUmlBlock, FrontmatterCard, local file links).
 */
function MarkdownPreview({ file, content, rootDir, onOpenFile }: { file: FilePayload; content: string; rootDir: string; onOpenFile: (target: string) => void }) {
  const markdownDirectory = getFileDirectory(file.abs);

  const frontmatter = useMemo(
    () => splitMarkdownMetadata(content),
    [content],
  );
  const body = useMemo(
    () => (frontmatter ? normalizeDisplayMath(frontmatter.body) : ""),
    [frontmatter],
  );

  const components = useMemo<Components>(() => ({
    code({ className, children, ...props }) {
      const lang = className?.replace("language-", "").toLowerCase() ?? "";
      const raw = String(children);
      const isBlock = className?.includes("language-") || raw.includes("\n");
      if (isBlock) {
        if (lang === "mermaid") return <MermaidBlock code={raw.replace(/\n$/, "")} defaultPreview />;
        if (isPlantUmlLang(lang)) return <PlantUmlBlock code={raw.replace(/\n$/, "")} lang={lang} />;
        return <CodeBlock code={raw.replace(/\n$/, "")} lang={lang} />;
      }
      return <code className={className} {...props}>{children}</code>;
    },
    pre({ children }) {
      return <>{children}</>;
    },
    a({ href, children, ...props }) {
      delete props.node;
      if (!href) return <a {...props}>{children}</a>;
      if (href.startsWith("#")) {
        return <a href={href} {...props} onClick={jumpToMarkdownFragment}>{children}</a>;
      }
      const linkedFile = resolveReaderFileLink(href, markdownDirectory, rootDir);
      if (!linkedFile) {
        if (isExternalMarkdownHref(href)) {
          return <a href={href} {...props} target="_blank" rel="noopener noreferrer">{children}</a>;
        }
        // A relative path outside the reader root (or otherwise not a file):
        // swallow the click instead of letting the window load
        // `127.0.0.1:<port>/<href>` as a page of its own.
        return <a href={href} {...props} onClick={(event) => event.preventDefault()}>{children}</a>;
      }
      const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
        // Decide before preventing: shouldOpenLocalFileInApp() reads defaultPrevented.
        const openInApp = shouldOpenLocalFileInApp(event);
        event.preventDefault();
        if (openInApp) onOpenFile(linkedFile.path);
      };
      return <a href={href} {...props} onClick={handleClick}>{children}</a>;
    },
    img({ src, alt, ...props }) {
      delete props.node;
      const imagePath = typeof src === "string" ? resolveLocalFileHref(src, markdownDirectory, rootDir) : null;
      const imageSrc = imagePath ? rawUrl(imagePath) : src;
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
    },
  }), [markdownDirectory, rootDir, onOpenFile]);

  return (
    <div className="md-preview-column">
      <div className="markdown-body markdown-file-preview">
        {frontmatter?.data && <FrontmatterCard data={frontmatter.data} />}
        <ReactMarkdown
          remarkPlugins={markdownPreviewRemarkPlugins}
          rehypePlugins={markdownPreviewRehypePlugins}
          urlTransform={markdownUrlTransform}
          components={components}
        >
          {body}
        </ReactMarkdown>
      </div>
    </div>
  );
}

function SourceEditor({ value, editable, markdown, onChange, locale }: {
  value: string;
  editable: boolean;
  markdown: boolean;
  onChange: (value: string) => void;
  locale: string;
}) {
  const composing = useRef(false);
  const plainPaste = useRef(false);
  return (
    <div className="md-editor-wrap">
      <textarea
        className="md-editor"
        value={value}
        readOnly={!editable}
        onChange={(event) => onChange(event.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={(event) => {
          plainPaste.current = (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v";
        }}
        onKeyUp={() => { plainPaste.current = false; }}
        onBlur={() => { plainPaste.current = false; composing.current = false; }}
        onPaste={(event) => {
          if (!markdown || !editable || composing.current || plainPaste.current) return;
          pasteIntoEditor(event, event.currentTarget, onChange);
        }}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        wrap="soft"
        dir="auto"
        aria-label={label(locale, "md.editorLabel")}
      />
    </div>
  );
}

export function Viewer({ file, mode, content, editable, rootDir, onOpenFile, onChange, locale }: ViewerProps) {
  const editor = (
    <div className="md-source-wrap md-source-editor-wrap">
      <SourceEditor value={content} editable={editable} markdown={file.kind === "markdown"} onChange={onChange} locale={locale} />
    </div>
  );

  if (file.kind === "markdown") {
    if (mode === "source") return editor;
    if (mode === "split") {
      return (
        <div className="md-split">
          <div className="md-split-pane md-split-preview">
            <MarkdownPreview file={file} content={content} rootDir={rootDir} onOpenFile={onOpenFile} />
          </div>
          <div className="md-split-pane md-split-source">{editor}</div>
        </div>
      );
    }
    return <MarkdownPreview file={file} content={content} rootDir={rootDir} onOpenFile={onOpenFile} />;
  }

  if (file.kind === "text") {
    return editor;
  }

  if (file.kind === "image") {
    const src = rawUrl(file.abs);
    return (
      <div className="md-media-wrap">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={file.name} />
      </div>
    );
  }

  if (file.kind === "audio") {
    return (
      <div className="md-media-wrap">
        <audio controls preload="metadata" src={rawUrl(file.abs)} aria-label={file.name} />
      </div>
    );
  }

  if (file.kind === "video") {
    return (
      <div className="md-media-wrap">
        <video controls playsInline preload="metadata" src={rawUrl(file.abs)} aria-label={file.name} />
      </div>
    );
  }

  if (file.kind === "pdf") {
    return (
      <iframe
        className="md-pdf-frame"
        src={rawUrl(file.abs)}
        title={file.name}
        style={{ height: "100%", minHeight: "100%" }}
      />
    );
  }

  if (file.kind === "toolarge") {
    return (
      <div className="md-message">
        <span>{label(locale, "md.tooLarge")}</span>
        <a href={rawUrl(file.abs)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>
          {label(locale, "md.openRaw")}
        </a>
      </div>
    );
  }

  // Binary: no inline preview, just the way to open it.
  return (
    <div className="md-message">
      <span>{file.name}</span>
      <a href={rawUrl(file.abs)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>
        {label(locale, "md.openRaw")}
      </a>
    </div>
  );
}
