import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { copyText } from "@/lib/clipboard";
import { FileApiError, fileRequest } from "@/lib/file-api";
import { getFileName } from "@/lib/file-paths";
import { label } from "@/lib/ui-labels";

interface RecoveryProps {
  locale: string;
  root: string;
  drafts: { key: string; abs: string; time: number; content: string }[];
  onOpenDraft: (key: string) => void;
  onDiscardDraft: (key: string) => void;
  onRestored: (path: string, isDir: boolean) => void;
  onClose: () => void;
}

interface RecoveryEntry {
  id: string;
  kind: "history" | "trash";
  path: string;
  time: number;
  size: number;
  isDir: boolean;
}

function pathKey(path: string) {
  const normalized = path.replace(/\\/g, "/");
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function rootPrefix(root: string) {
  return pathKey(root).replace(/\/+$/, "") + "/";
}

// Use native modal focus containment and focus restoration, including for confirmations.
function Modal({ title, wide, onClose, children }: {
  title: string; wide?: boolean; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={title}
      className="md-recovery-modal"
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose(); }}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onPointerDown={(event) => { backdrop.current = event.target === event.currentTarget; }}
      onPointerCancel={() => { backdrop.current = false; }}
      onClick={(event) => {
        if (backdrop.current && event.target === event.currentTarget) onClose();
        backdrop.current = false;
      }}
    >
      <div className={`md-confirm-dialog${wide ? " md-recovery-wide" : ""}`}>
        <strong className="md-confirm-title">{title}</strong>
        {children}
      </div>
    </dialog>
  );
}

function CopyDraft({ locale, text }: { locale: string; text: string }) {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 2000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return (
    <button type="button" className="md-confirm-btn" aria-live="polite" onClick={() => {
      copyText(text).then(() => setNotice("md.copied"), () => setNotice("md.copyFailed"));
    }}>
      {label(locale, notice || "md.copyDraft")}
    </button>
  );
}

function DiscardDraft({ locale, path, reload, onDiscard }: {
  locale: string; path?: string; reload?: boolean; onDiscard: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const action = label(locale, reload ? "md.discardReload" : "md.discardDraft");
  return (
    <>
      <button type="button" className="md-confirm-btn" onClick={() => setConfirm(true)}>{action}</button>
      {confirm && (
        <Modal title={label(locale, "md.confirmDiscardDraft")} onClose={() => setConfirm(false)}>
          {path && <div className="md-confirm-target">{path}</div>}
          <p className="md-confirm-hint">{label(locale, "md.discardDraftHint")}</p>
          <div className="md-confirm-actions">
            <button type="button" className="md-confirm-btn" onClick={() => setConfirm(false)}>{label(locale, "md.cancel")}</button>
            <button type="button" className="md-confirm-btn is-danger" onClick={() => { setConfirm(false); onDiscard(); }}>{action}</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function writeError(locale: string, cause: unknown, fallback: string) {
  if (cause instanceof FileApiError) {
    const { status, code } = cause;
    if (code === "root_changed") return label(locale, "md.rootChanged");
    if (code === "exists" || status === 409) return label(locale, "md.nameExists");
    if (code === "invalid_name") return label(locale, "md.invalidName");
    if (code === "forbidden" || status === 403) return label(locale, "md.forbidden");
    if (code === "not_found" || status === 404) return label(locale, "md.notFound");
  }
  return cause instanceof Error && cause.message ? `${fallback}: ${cause.message}` : fallback;
}

function NameDialog({ locale, entry, onSubmit, onClose }: {
  locale: string; entry?: RecoveryEntry; onSubmit: (name: string) => Promise<void>; onClose: () => void;
}) {
  const base = entry ? getFileName(entry.path) : "";
  const dot = entry?.isDir ? -1 : base.lastIndexOf(".");
  const end = dot > 0 ? dot : base.length;
  const stem = base.slice(0, end) + (entry?.kind === "history" ? " (1)" : "");
  const [name, setName] = useState(stem + base.slice(end));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const action = label(locale, entry ? "md.restore" : "md.saveAs");
  useEffect(() => {
    input.current?.focus();
    input.current?.setSelectionRange(0, stem.length);
  }, [stem]);

  async function submit() {
    if (busy) return;
    if (!name.trim() || /^[. ]|[. ]$|[\x00-\x1f<>:"|?*\\/]/.test(name)) {
      setError(label(locale, "md.invalidName"));
      input.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSubmit(name);
      onClose();
    } catch (cause) {
      setBusy(false);
      setError(writeError(locale, cause, label(locale, entry ? "md.restoreFailed" : "md.saveFailed")));
      input.current?.focus();
    }
  }

  return (
    <Modal title={action} onClose={() => { if (!busy) onClose(); }}>
      {entry && <div className="md-confirm-target">{entry.path}</div>}
      <p className="md-confirm-hint">{label(locale, "md.siblingNameHint")}</p>
      <input
        ref={input} className={`md-confirm-input${error ? " is-error" : ""}`}
        aria-label={label(locale, "md.namePlaceholder")} aria-invalid={!!error}
        value={name} readOnly={busy} spellCheck={false} autoComplete="off" autoCapitalize="off"
        onChange={(event) => { setName(event.target.value); setError(""); }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          void submit();
        }}
      />
      {error && <p role="alert" className="md-confirm-error">{error}</p>}
      <div className="md-confirm-actions">
        <button type="button" className="md-confirm-btn" disabled={busy} onClick={onClose}>{label(locale, "md.cancel")}</button>
        <button type="button" className="md-confirm-btn is-primary" disabled={busy} onClick={submit}>{action}</button>
      </div>
    </Modal>
  );
}

export function RecoveryDialog(props: RecoveryProps) {
  return <RecoveryCenter key={props.root} {...props} />;
}

function RecoveryCenter({ locale, root, drafts, onOpenDraft, onDiscardDraft, onRestored, onClose }: RecoveryProps) {
  const [entries, setEntries] = useState<RecoveryEntry[] | null>(null);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<RecoveryEntry | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const prefix = rootPrefix(root);
  useEffect(() => {
    let active = true;
    fileRequest<{ root: string; entries: RecoveryEntry[] }>("/api/recovery").then((data) => {
      if (!active) return;
      if (!root || rootPrefix(data.root) !== prefix) setError("md.rootChanged");
      else setEntries(data.entries.map((entry) => ({ ...entry, path: entry.path.replace(/\\/g, "/") })));
    }).catch(() => { if (active) setError("md.recoveryFailed"); });
    return () => { active = false; };
  }, [root, prefix]);

  const localDrafts = drafts
    .filter(({ abs }) => root && pathKey(abs).startsWith(prefix))
    .map((draft) => ({ ...draft, path: draft.abs.slice(prefix.length).replace(/\\/g, "/") }));
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" });

  return (
    <Modal wide title={label(locale, "md.recovery")} onClose={onClose}>
      <div className="md-confirm-sub" title={root}>{root}</div>
      <div className="md-recovery-list" ref={list}>
        {localDrafts.length > 0 && <h3>{label(locale, "md.drafts")}</h3>}
        {localDrafts.map((draft) => (
          <div className="md-recovery-row" key={draft.key} role="group" aria-label={draft.path}>
            <div className="md-recovery-meta">{draft.path}<small>{date.format(draft.time)}</small></div>
            <CopyDraft locale={locale} text={draft.content} />
            <button type="button" className="md-confirm-btn" onClick={() => { onOpenDraft(draft.key); onClose(); }}>
              {label(locale, "md.openDraft")}
            </button>
            <DiscardDraft locale={locale} path={draft.path} onDiscard={() => onDiscardDraft(draft.key)} />
          </div>
        ))}
        {error ? <p role="alert" className="md-confirm-error">{label(locale, error)}</p>
          : !entries && <p role="status" className="md-confirm-hint">{label(locale, "md.recoveryLoading")}</p>}
        {(["history", "trash"] as const).map((kind) => {
          const items = entries?.filter((entry) => entry.kind === kind);
          if (!items?.length) return null;
          return (
            <section key={kind}>
              <h3>{label(locale, `md.${kind}`)}</h3>
              {items.map((entry) => (
                <div className="md-recovery-row" key={entry.id} role="group" aria-label={entry.path}>
                  <div className="md-recovery-meta">
                    {entry.path}{entry.isDir && "/"}
                    <small>{date.format(entry.time)} · {entry.size.toLocaleString(locale)} B</small>
                  </div>
                  <button type="button" className="md-confirm-btn" onClick={() => setTarget(entry)}>{label(locale, "md.restore")}</button>
                </div>
              ))}
            </section>
          );
        })}
      </div>
      <div className="md-confirm-actions">
        <button type="button" className="md-confirm-btn" onClick={onClose}>{label(locale, "md.close")}</button>
      </div>
      {target && (
        <NameDialog locale={locale} entry={target} onClose={() => setTarget(null)} onSubmit={async (name) => {
          const result = await fileRequest<{ path: string }>("/api/restore", { root, id: target.id, name });
          if (!list.current) return; // The root may have changed while restoring.
          onRestored(result.path.replace(/\\/g, "/"), target.isDir);
          onClose();
        }} />
      )}
    </Modal>
  );
}

export function ConflictBar({ locale, draft, disk, onReload, onSaveAs }: {
  locale: string; draft: string; disk: string | null; onReload: () => void; onSaveAs: (name: string) => Promise<void>;
}) {
  const [panel, setPanel] = useState<"disk" | "save" | null>(null);
  const close = () => setPanel(null);
  return (
    <div className="md-conflict-bar">
      <strong role="alert">{label(locale, disk === null ? "md.conflictDeleted" : "md.conflictChanged")}</strong>
      {disk !== null && (
        <button type="button" className="md-confirm-btn" onClick={() => setPanel("disk")}>{label(locale, "md.viewDisk")}</button>
      )}
      <CopyDraft locale={locale} text={draft} />
      <button type="button" className="md-confirm-btn is-primary" onClick={() => setPanel("save")}>{label(locale, "md.saveAs")}</button>
      <DiscardDraft locale={locale} reload={disk !== null} onDiscard={onReload} />
      {panel === "disk" && disk !== null && (
        <Modal wide title={label(locale, "md.viewDisk")} onClose={close}>
          <textarea className="md-confirm-target md-disk-text" aria-label={label(locale, "md.viewDisk")} readOnly value={disk} />
          <div className="md-confirm-actions">
            <button type="button" className="md-confirm-btn" onClick={close}>{label(locale, "md.close")}</button>
          </div>
        </Modal>
      )}
      {panel === "save" && <NameDialog locale={locale} onSubmit={onSaveAs} onClose={close} />}
    </div>
  );
}
