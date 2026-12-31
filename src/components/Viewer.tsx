import { memo, type MouseEvent, type ReactNode, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { VirtualEditor, type EditorHandoff } from "./VirtualEditor";
import { documentString, type DocumentText } from "@/lib/documents";
import { previewSections, SECTION_THRESHOLD } from "@/lib/preview-sections";
import { SectionedPreview } from "./SectionedPreview";
import { revealFragment } from "@/lib/preview-window";
import { useBlobUrl, useEditorInput, type AttachmentProps } from "@/hooks/useAttachments";
import ReactMarkdown, { type Components } from "react-markdown";
import { FrontmatterCard } from "./FrontmatterCard";
import { CodeBlock, MermaidBlock } from "./MermaidBlock";
import { PlantUmlBlock } from "./PlantUmlBlock";
import { ReadOnlySource } from "./ReadOnlySource";
import { label } from "@/lib/ui-labels";
import { applyIndent, detectIndentUnit, indentShortcut } from "@/lib/indent";
import { encodeFilePathForApi, getFileDirectory } from "@/lib/file-paths";
import { resolveLocalFileHref, resolveReaderFileLink, shouldOpenLocalFileInApp } from "@/lib/file-links";
import {
  isExternalMarkdownHref,
  jumpToMarkdownFragment,
  markdownPreviewRemarkPlugins,
  markdownUrlTransform,
  preparePreview,
} from "@/lib/markdown";
import { isPlantUmlLang } from "@/lib/plantuml";
import { AUTO_DIRECTION_LIMIT, needsVirtualEditor, textDirection } from "@/lib/notes";
import { splitMarkdownMetadata } from "@/lib/frontmatter";
import type { FilePayload } from "@/types";
import type { DraftAsset } from "@/lib/attachments";
import "@/styles/editor.css";

interface ViewerProps extends Omit<AttachmentProps, "onChange"> {
  onChange: (text: DocumentText, assets?: DraftAsset[]) => void;
  file: FilePayload;
  mode: "preview" | "source" | "split";
  /** Current text: the saved content, or the unsaved draft while editing. */
  content: DocumentText;
  editable: boolean;
  wrapLines?: boolean;
  /** Absolute path of the reader's root folder; local links are confined to it. */
  rootDir: string;
  onOpenFile: (target: string) => void;
  locale: string;
}

function PendingAsset({ asset, alt, children }: { asset: DraftAsset; alt?: string; children?: ReactNode }) {
  const url = useBlobUrl(asset.blob);
  if (!url) return null;
  return alt !== undefined ? <img src={url} alt={alt} /> : <a href={url} download={asset.name}>{children}</a>;
}

function rawUrl(absPath: string): string {
  return `/api/files/${encodeFilePathForApi(absPath)}?type=read`;
}

/**
 * The document preview: the same ReactMarkdown call FileViewer makes in pi-web
 * (markdownPreviewRemarkPlugins / markdownPreviewRehypePlugins, CodeBlock,
 * MermaidBlock, PlantUmlBlock, FrontmatterCard, local file links).
 */
function MarkdownPreview({ file, content, rootDir, onOpenFile, assets, mode }: ViewerProps) {
  // Delay only the preview, never the editor, the dirty flag or a manual save.
  const [settled, setSettled] = useState(content);
  const live = mode === "split" && typeof content !== "string";
  useEffect(() => {
    if (!live) {
      if (mode === "split" && needsVirtualEditor(file, content)) setSettled(content);
      return;
    }
    const timer = window.setTimeout(() => setSettled(content), 300);
    return () => window.clearTimeout(timer);
  }, [content, live, mode, file]);
  const deferred = useDeferredValue(live ? settled : content);
  const preview = mode === "split" && (live || content.length >= SECTION_THRESHOLD) ? deferred : content;
  const text = documentString(preview);
  return <PreviewBody directory={getFileDirectory(file.abs)} content={text} rootDir={rootDir} onOpenFile={onOpenFile} assets={assets} />;
}

const PreviewBody = memo(function PreviewBody({ directory: markdownDirectory, content, rootDir, onOpenFile, assets }:
  Pick<ViewerProps, "rootDir" | "onOpenFile" | "assets"> & { directory: string; content: string }) {
  const pending = useMemo(() => new Map(assets?.map(asset => [`assets/${asset.name}`, asset])), [assets]);

  const frontmatter = useMemo(
    () => splitMarkdownMetadata(content),
    [content],
  );
  const sections = useMemo(() => previewSections(content, frontmatter.body), [content, frontmatter]);
  const preview = useMemo(() => sections.length ? null : preparePreview(content, frontmatter.body), [sections, content, frontmatter]);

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
    pre({ children, node }) {
      return <div data-source-line={node?.properties.dataSourceLine}>{children}</div>;
    },
    a({ href, children, ...props }) {
      delete props.node;
      if (!href) return <a {...props}>{children}</a>;
      if (href.startsWith("#")) {
        return <a href={href} {...props} onClick={event => jumpToMarkdownFragment(event, revealFragment)}>{children}</a>;
      }
      const attachment = pending.get(href.replace(/^\.\//, ""));
      if (attachment) return <PendingAsset asset={attachment}>{children}</PendingAsset>;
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
      const attachment = typeof src === "string" ? pending.get(src.replace(/^\.\//, "")) : undefined;
      if (attachment) return <PendingAsset asset={attachment} alt={alt ?? ""} />;
      const imageSrc = imagePath ? rawUrl(imagePath) : src;
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
    },
  }), [markdownDirectory, rootDir, onOpenFile, pending]);

  return (
    <div className="md-preview-column">
      <div className="markdown-body markdown-file-preview">
        {frontmatter?.data && <FrontmatterCard data={frontmatter.data} />}
        {preview ? <ReactMarkdown
          remarkPlugins={markdownPreviewRemarkPlugins}
          rehypePlugins={preview.plugins}
          urlTransform={markdownUrlTransform}
          components={components}
        >
          {preview.text}
        </ReactMarkdown> : <SectionedPreview sections={sections} components={components} />}
      </div>
    </div>
  );
});

function SourceEditor(props: ViewerProps & { content: string; handoff: EditorHandoff }) {
  const { content, editable, file, locale, wrapLines = true } = props;
  const markdown = file.kind === "markdown";
  const tabReleased = useRef(false);
  // Sample the draft on first Tab (including pasted code), not every keystroke.
  // Keep the unit stable across repeated indentation until the baseline changes.
  const indent = useRef<{ version?: string; unit: string } | null>(null);
  const { ref, change, composing, plainPaste, onPaste, onDragOver, onDrop } = useEditorInput(props, markdown);
  const { handoff } = props;
  useLayoutEffect(() => {
    const editor = ref.current!;
    const caret = handoff.current;
    handoff.current = null;
    if (caret && document.activeElement === document.body) {
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(caret.from, caret.to);
    }
    return () => {
      if (document.activeElement === editor) handoff.current = { from: editor.selectionStart, to: editor.selectionEnd };
    };
  }, [ref, handoff]);
  const dir = useMemo(() => content.length > AUTO_DIRECTION_LIMIT ? textDirection(content) : "auto", [content]);
  return (
    <div className="md-editor-wrap">
      <textarea
        className="md-editor"
        ref={ref}
        data-drop-id={editable && markdown ? props.documentId : undefined}
        value={content}
        readOnly={!editable}
        onChange={(event) => change(event.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onFocus={() => { tabReleased.current = false; }}
        onKeyDown={(event) => {
          plainPaste.current = (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v";
          const editor = event.currentTarget;
          if (editor.readOnly || !markdown) return;
          const action = indentShortcut(event.nativeEvent, composing.current, tabReleased.current);
          if (!action) return;
          event.preventDefault();
          if (action === "release") {
            tabReleased.current = true;
            return;
          }
          if (!indent.current || indent.current.version !== file.version) {
            indent.current = { version: file.version, unit: detectIndentUnit(editor.value) };
          }
          applyIndent(editor, indent.current.unit, action === "outdent", change);
        }}
        onKeyUp={() => { plainPaste.current = false; }}
        onBlur={() => { plainPaste.current = false; composing.current = false; }}
        onPaste={onPaste}
        onDragOver={onDragOver}
        onDrop={onDrop}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        wrap={wrapLines ? "soft" : "off"}
        dir={dir}
        aria-label={label(locale, "md.editorLabel")}
      />
    </div>
  );
}

function EditorPane(props: ViewerProps) {
  // This ref survives crossing the size threshold, but not a tab/view switch.
  const handoff: EditorHandoff = useRef(null);
  return (
    <div className="md-source-wrap md-source-editor-wrap">
      {typeof props.content !== "string" || needsVirtualEditor(props.file, props.content)
        ? <VirtualEditor {...props} handoff={handoff} />
        : <SourceEditor {...props} content={props.content} handoff={handoff} />}
    </div>
  );
}

export function Viewer(props: ViewerProps) {
  const { file, mode, locale } = props;
  const editor = <EditorPane {...props} />;

  if (file.kind === "markdown") {
    if (!props.editable) return <MarkdownPreview {...props} />;
    if (mode === "source") return editor;
    if (mode === "split") {
      return (
        <div className="md-split">
          <div className="md-split-pane md-split-preview">
            <MarkdownPreview {...props} />
          </div>
          <div className="md-split-pane md-split-source">{editor}</div>
        </div>
      );
    }
    return <MarkdownPreview {...props} />;
  }

  if (file.kind === "text") {
    return <ReadOnlySource content={documentString(props.content)} language={file.language} wrapLines={props.wrapLines} />;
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
