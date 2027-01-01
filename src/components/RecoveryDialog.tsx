import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { copyText } from "@/lib/clipboard";
import { FileApiError, fileRequest } from "@/lib/file-api";
import { getFileName } from "@/lib/file-paths";
import { LARGE_NOTE_THRESHOLD, noteName } from "@/lib/notes";
import { label } from "@/lib/ui-labels";
import { documentString, type DocumentText } from "@/lib/documents";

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

interface RecoveryData {
  root: string;
  entries: RecoveryEntry[];
  trashLimitBytes: number;
  trashLimitEntries: number;
}

function formatBytes(bytes: number, locale: string) {
  const units = ["B", "KiB", "MiB", "GiB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${bytes.toLocaleString(locale, { maximumFractionDigits: 2 })} ${units[unit]}`;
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

function CopyDraft({ locale, text }: { locale: string; text: DocumentText }) {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 2000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return (
    <button type="button" className="md-confirm-btn" aria-live="polite" onClick={() => {
      copyText(documentString(text)).then(() => setNotice("md.copied"), () => setNotice("md.copyFailed"));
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

type RecoveryVersion = RecoveryEntry & { ordinal: number; delta?: number };

// Number only the retained records for this path, not application releases or
// disk revisions. Keep the original ID for every restore and purge operation.
export function groupVersions(entries: RecoveryEntry[]) {
  const groups = new Map<string, RecoveryEntry[]>();
  for (const entry of [...entries].sort((a, b) => b.time - a.time)) {
    const path = entry.path + (entry.isDir ? "/" : "");
    const group = groups.get(path);
    if (group) group.push(entry);
    else groups.set(path, [entry]);
  }
  return Array.from(groups, ([path, items]) => ({ path, versions: items.map((entry, i) => ({
    ...entry, ordinal: items.length - i,
    delta: entry.kind === "history" && items[i + 1] ? entry.size - items[i + 1].size : undefined,
  })) }));
}

function versionInfo(entry: RecoveryVersion, date: Intl.DateTimeFormat, locale: string) {
  const delta = entry.delta === undefined ? "" : ` (${entry.delta.toLocaleString(locale, { signDisplay: "exceptZero" })} B)`;
  return `#${entry.ordinal} · ${date.format(entry.time)} · ${entry.size.toLocaleString(locale)} B${delta}`;
}

export function RecoveryRecords({ locale, groups, date, onRestore, onPurge }: {
  locale: string; groups: ReturnType<typeof groupVersions>; date: Intl.DateTimeFormat;
  onRestore: (entry: RecoveryVersion) => void; onPurge: (entry: RecoveryVersion) => void;
}) {
  return groups.map(({ path, versions }) => {
    function row(entry: RecoveryVersion) {
      const info = versionInfo(entry, date, locale);
      return (
        <div key={entry.id} className="md-recovery-row" role="group" aria-label={`${path} · ${info}`}>
          <span className="md-recovery-meta">{info}</span>
          <button type="button" className="md-confirm-btn" onClick={() => onRestore(entry)}>{label(locale, "md.restore")}</button>
          {entry.kind === "trash" && (
            <button type="button" className="md-confirm-btn md-purge-action" onClick={() => onPurge(entry)}>
              {label(locale, "md.purgeItem")}
            </button>
          )}
        </div>
      );
    }
    return (
      <section className="md-recovery-group" key={path}>
        <strong><bdi>{path}</bdi></strong>
        {row(versions[0])}
        {versions.length > 1 && <details>
          <summary>{label(locale, "md.recoveryOlder").replace("{n}", (versions.length - 1).toLocaleString(locale))}</summary>
          {versions.slice(1).map(row)}
        </details>}
      </section>
    );
  });
}

function NameDialog({ locale, entry, description, onSubmit, onClose }: {
  locale: string; entry?: RecoveryEntry; description?: string; onSubmit: (name: string) => Promise<void>; onClose: () => void;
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
    const targetName = entry ? name : noteName(name);
    if (entry && !entry.isDir && /\.md$/i.test(base) !== /\.md$/i.test(targetName)) {
      setError(label(locale, "md.renameNoteType"));
      input.current?.focus();
      return;
    }
    if (!targetName.trim() || /^[. ]|[. ]$|[\x00-\x1f<>:"|?*\\/]/.test(targetName)) {
      setError(label(locale, "md.invalidName"));
      input.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSubmit(targetName);
      onClose();
    } catch (cause) {
      setBusy(false);
      setError(writeError(locale, cause, label(locale, entry ? "md.restoreFailed" : "md.saveFailed")));
      input.current?.focus();
    }
  }

  return (
    <Modal title={action} onClose={() => { if (!busy) onClose(); }}>
      {entry && <div className="md-confirm-target">{entry.path}{entry.isDir && "/"}
        <div className="md-confirm-hint">{description}</div>
      </div>}
      <p className="md-confirm-hint">
        {label(locale, "md.siblingNameHint")} {!entry && label(locale, "md.saveNoteHint")}
      </p>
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
  const [data, setData] = useState<RecoveryData | null>(null);
  const [category, setCategory] = useState<"drafts" | "history" | "trash" | null>(null);
  const [confirmation, setConfirmation] = useState<{ items: RecoveryVersion[]; all: boolean } | null>(null);
  const [purging, setPurging] = useState(false);
  const [lastPurge, setLastPurge] = useState<{ ids: Set<string>; error: string } | null>(null);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<RecoveryVersion | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const cancelPurge = useRef<HTMLButtonElement>(null);
  const prefix = rootPrefix(root);
  useLayoutEffect(() => {
    // A long, scrollable selection may otherwise receive native dialog focus.
    if (confirmation) cancelPurge.current?.focus();
  }, [confirmation]);
  useEffect(() => {
    let active = true;
    fileRequest<RecoveryData>("/api/recovery").then((result) => {
      if (!active) return;
      if (!root || rootPrefix(result.root) !== prefix) setError("md.rootChanged");
      else if (!(result.trashLimitBytes > 0 && result.trashLimitEntries > 0)) setError("md.recoveryFailed");
      else setData({ ...result, entries: result.entries.map((entry) => ({ ...entry, path: entry.path.replace(/\\/g, "/") })) });
    }).catch(() => { if (active) setError("md.recoveryFailed"); });
    return () => { active = false; };
  }, [root, prefix, lastPurge]);

  async function purge() {
    if (purging || !confirmation) return;
    setPurging(true);
    // Never expand an earlier confirmation to include a newly trashed record.
    const ids = confirmation.items.map(({ id }) => id);
    const warning = label(locale, "md.purgeFailed");
    let failure = "";
    try {
      const result = await fileRequest<{ ok: boolean; removed: number }>("/api/purge", { root, ids });
      if (!result.ok || result.removed !== ids.length) failure = warning;
    } catch (cause) {
      failure = cause instanceof FileApiError && [403, 404, 409].includes(cause.status)
        ? `${writeError(locale, cause, warning)} · ${warning}` : warning;
    } finally {
      // A batch or its response may have failed partway through. Discard the
      // stale snapshot and require a new confirmation even for a retry.
      setData(null);
      setError("");
      setConfirmation(null);
      setPurging(false);
      setLastPurge({ ids: new Set(ids), error: failure });
    }
  }

  const history = data?.entries.filter(entry => entry.kind === "history") ?? [];
  const trashGroups = groupVersions(data?.entries.filter(entry => entry.kind === "trash") ?? []);
  const trash = trashGroups.flatMap(group => group.versions);
  const bytes = trash.reduce((sum, entry) => sum + entry.size, 0);
  const purgeError = lastPurge?.error || (lastPurge && trash.some(({ id }) => lastPurge.ids.has(id))
    ? label(locale, "md.purgeFailed") : "");
  const purgeAction = label(locale, confirmation?.all ? "md.emptyTrash" : "md.purgeItem");

  const localDrafts = drafts
    .filter(({ abs }) => root && pathKey(abs).startsWith(prefix))
    .map((draft) => ({ ...draft, path: draft.abs.slice(prefix.length).replace(/\\/g, "/") }));
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" });
  const counts = { drafts: localDrafts.length, history: history.length, trash: trash.length };
  const selected = category ?? (counts.drafts ? "drafts" : counts.history || !counts.trash ? "history" : "trash");
  const describe = (entry: RecoveryVersion) => `${label(locale, entry.kind === "history" ? "md.recoveryBackup" : "md.trash")} · ${versionInfo(entry, date, locale)}`;

  return (
    <Modal wide title={label(locale, "md.recovery")} onClose={onClose}>
      <div className="md-confirm-sub" title={root}>{root}</div>
      <div className="md-recovery-categories" role="group" aria-label={label(locale, "md.recovery")}>
        {(["drafts", "history", "trash"] as const).map(kind => (
          <button key={kind} type="button" className="md-confirm-btn" aria-pressed={selected === kind}
            onClick={() => { setCategory(kind); if (list.current) list.current.scrollTop = 0; }}>
            {label(locale, kind === "drafts" ? "md.recoveryDrafts" : `md.${kind}`)} · {data || kind === "drafts" ? counts[kind] : "…"}
          </button>
        ))}
      </div>
      {data && selected === "trash" && (
        <div className="md-purge-summary">
          <span title={`${bytes.toLocaleString(locale)} / ${data.trashLimitBytes.toLocaleString(locale)} B`}>
            {label(locale, "md.trashUsage").replace("{count}", `${trash.length.toLocaleString(locale)} / ${data.trashLimitEntries.toLocaleString(locale)}`)}
            {` · ${formatBytes(bytes, locale)} / ${formatBytes(data.trashLimitBytes, locale)}`}
          </span>
          {(bytes >= data.trashLimitBytes || trash.length >= data.trashLimitEntries) && (
            <strong className="md-confirm-dirty">{label(locale, "md.trashFull")}</strong>
          )}
          {trash.length > 0 && (
            <button type="button" className="md-confirm-btn md-purge-action" onClick={() => setConfirmation({ items: trash, all: true })}>
              {label(locale, "md.emptyTrash")}
            </button>
          )}
        </div>
      )}
      {purgeError && <p role="alert" className="md-confirm-error">{purgeError}</p>}
      {error ? <p role="alert" className="md-confirm-error">{label(locale, error)}</p>
        : !data && <p role="status" className="md-confirm-hint">{label(locale, "md.recoveryLoading")}</p>}
      <div className="md-recovery-list" ref={list}>
        <p className="md-confirm-hint">{label(locale, selected === "drafts" ? "md.drafts" : selected === "history" ? "md.historyHint" : "md.trashHint")}</p>
        {(data || selected === "drafts") && !counts[selected] && <p className="md-confirm-hint" role="status">{label(locale, "md.recoveryEmpty")}</p>}
        {selected === "drafts" && localDrafts.map((draft) => (
          <div className="md-recovery-row" key={draft.key} role="group" aria-label={draft.path}>
            <div className="md-recovery-meta">{draft.path}
              <small>{date.format(draft.time)}{draft.content && ` · ${draft.content.slice(0, 72).trim()}`}</small>
            </div>
            <CopyDraft locale={locale} text={draft.content} />
            <button type="button" className="md-confirm-btn" onClick={() => { onOpenDraft(draft.key); onClose(); }}>
              {label(locale, "md.openDraft")}
            </button>
            <DiscardDraft locale={locale} path={draft.path} onDiscard={() => onDiscardDraft(draft.key)} />
          </div>
        ))}
        {selected !== "drafts" && data && <RecoveryRecords key={selected} locale={locale} date={date}
          groups={selected === "trash" ? trashGroups : groupVersions(history)} onRestore={setTarget}
          onPurge={entry => setConfirmation({ items: [entry], all: false })} />}
      </div>
      <div className="md-confirm-actions">
        <button type="button" className="md-confirm-btn" onClick={onClose}>{label(locale, "md.close")}</button>
      </div>
      {confirmation && (
        <Modal title={purgeAction} onClose={() => { if (!purging) setConfirmation(null); }}>
          <div className="md-confirm-target">{root}</div>
          <p className="md-confirm-hint md-confirm-dirty">
            {label(locale, "md.purgeHint").replace("{n}", confirmation.items.length.toLocaleString(locale))}
          </p>
          <div className="md-purge-items">
            {confirmation.items.map(entry => <div key={entry.id} className="md-recovery-row">
              <div className="md-recovery-meta">{entry.path}{entry.isDir && "/"}<small>{describe(entry)}</small></div>
            </div>)}
          </div>
          <div className="md-confirm-actions">
            <button type="button" ref={cancelPurge} className="md-confirm-btn" disabled={purging} onClick={() => setConfirmation(null)}>{label(locale, "md.cancel")}</button>
            <button type="button" className="md-confirm-btn is-danger" disabled={purging} onClick={purge}>{purgeAction}</button>
          </div>
        </Modal>
      )}
      {target && (
        <NameDialog locale={locale} entry={target} description={describe(target)} onClose={() => setTarget(null)} onSubmit={async (name) => {
          const result = await fileRequest<{ path: string }>("/api/restore", { root, id: target.id, name });
          if (!list.current) return; // The root may have changed while restoring.
          onRestored(result.path.replace(/\\/g, "/"), target.isDir);
          onClose();
        }} />
      )}
    </Modal>
  );
}

export function ConflictBar({ locale, draft, disk, readOnly, onReload, onSaveAs }: {
  locale: string; draft: DocumentText; disk: string | null; readOnly?: boolean; onReload: () => void; onSaveAs: (name: string) => Promise<void>;
}) {
  const [panel, setPanel] = useState<"disk" | "save" | null>(null);
  const close = () => setPanel(null);
  return (
    <div className="md-conflict-bar">
      <strong role="alert">{label(locale, readOnly ? "md.conflictReadOnly" : disk === null ? "md.conflictDeleted" : "md.conflictChanged")}</strong>
      {disk !== null && (
        <button type="button" className="md-confirm-btn" onClick={() => setPanel("disk")}>{label(locale, "md.viewDisk")}</button>
      )}
      <CopyDraft locale={locale} text={draft} />
      <button type="button" className="md-confirm-btn is-primary" onClick={() => setPanel("save")}>{label(locale, "md.saveAs")}</button>
      <DiscardDraft locale={locale} reload={disk !== null} onDiscard={onReload} />
      {panel === "disk" && disk !== null && (
        <Modal wide title={label(locale, "md.viewDisk")} onClose={close}>
          {disk.length > LARGE_NOTE_THRESHOLD
            ? <pre className="md-confirm-target md-disk-text" aria-label={label(locale, "md.viewDisk")} tabIndex={0}>{disk}</pre>
            : <textarea className="md-confirm-target md-disk-text" aria-label={label(locale, "md.viewDisk")} readOnly value={disk} />}
          <div className="md-confirm-actions">
            <button type="button" className="md-confirm-btn" onClick={close}>{label(locale, "md.close")}</button>
          </div>
        </Modal>
      )}
      {panel === "save" && <NameDialog locale={locale} onSubmit={onSaveAs} onClose={close} />}
    </div>
  );
}
