import { label } from "@/lib/ui-labels";

const paths = {
  notebook: "M5 3h13a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM8 3v18m4-13h4m-4 4h3",
  files: "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.5 5 5",
  outline: "M3 5h2m4 0h12M3 12h2m4 0h9M3 19h2m4 0h12",
  filter: "M3 5h18M6 12h12m-9 7h6",
  openFile: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8m-8 4h5",
  openFolder: "M3 18V6a2 2 0 0 1 2-2h5l2 3h6a2 2 0 0 1 2 2M3 19l3-8h16l-3 9H4a1 1 0 0 1-1-1Z",
  menuNewFile: "M13 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8l6 6v3m-6-9v6h6m-2 6v7m-3.5-3.5h7",
  menuNewFolder: "M11 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v3m-3 2v8m-4-4h8",
  preview: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  source: "m7 6-5 6 5 6m10-12 5 6-5 6M14 4l-4 16",
  split: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm7 0v16",
};

export function WorkspaceIcon({ name }: { name: keyof typeof paths }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function OpenActions({ locale, compact = false }: { locale: string; compact?: boolean }) {
  return <>{(["openFile", "openFolder"] as const).map(action => {
    const title = label(locale, `md.${action}`);
    return <button key={action} type="button" className={compact ? "md-icon-btn" : "md-start-action"}
      title={title} aria-label={title} onClick={() => {
        window.location.href = action === "openFile" ? "pi-md://pick-file" : "pi-md://pick-folder";
      }}>
      <WorkspaceIcon name={action} />{!compact && title}
    </button>;
  })}</>;
}

export function EmptyWorkspace({ locale, desktop, onCreate, onBrowse }: {
  locale: string;
  desktop: boolean;
  onCreate?: () => void;
  onBrowse?: () => void;
}) {
  return (
    <div className="md-empty">
      <span className="md-notebook"><WorkspaceIcon name="notebook" /></span>
      <h1>{onBrowse ? label(locale, "md.pickFile") : "Pi Web MarkDown"}</h1>
      <p className="md-empty-hint">{label(locale, "md.pickFileHint")}</p>
      <div className="md-start-actions">
        {onCreate && <button type="button" className="md-start-action is-primary" onClick={onCreate}>
          <WorkspaceIcon name="menuNewFile" />{label(locale, "md.menuNewFile")}<kbd>Ctrl+N</kbd>
        </button>}
        {onBrowse && <button className="md-start-action" type="button" onClick={onBrowse}>
          <WorkspaceIcon name="files" />{label(locale, "md.browseFiles")}
        </button>}
        {desktop && <OpenActions locale={locale} />}
      </div>
    </div>
  );
}
