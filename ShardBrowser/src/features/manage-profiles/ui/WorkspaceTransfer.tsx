import { useRef, useState, type ReactNode } from "react";
import { open, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Button, DialogModal } from "@proxyshard/shardx-ui-kit";
import { DownloadIcon, UploadIcon } from "../../../shared/icons";
import { toast } from "../../../shared/model/toast";
import { useT } from "../../../shared/i18n";
import { useProfile, processKill, processList, workspaceExport, workspaceBackup, workspaceImport, workspaceRestore, workspacePreview, type WorkspacePreview } from "../../../entities/profile";

type ExportRequest = { profileIds: string[] | null };

function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

type TransferControls = {
  exportButton: ReactNode;
  importButton: ReactNode;
  backupTools: ReactNode;
};

export function WorkspaceTransfer({ children }: {
  children?: (controls: TransferControls) => ReactNode;
} = {}) {
  const t = useT();
  const selected = useProfile((s) => s.selected);
  const [busy, setBusy] = useState<"checking" | "closing" | "export" | "preview" | "import" | null>(null);
  const operation = useRef(false);
  const [pendingExport, setPendingExport] = useState<ExportRequest | null>(null);
  const [runningCount, setRunningCount] = useState(0);
  const [preview, setPreview] = useState<WorkspacePreview | null>(null);
  const [importPath, setImportPath] = useState<string | null>(null);
  const [restore, setRestore] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const blocked = busy !== null || pendingExport !== null || preview !== null;
  const conflicts = preview?.profile_entries.filter((entry) => entry.conflict) ?? [];
  const needsAcknowledgement = restore || conflicts.length > 0;

  const closePreview = () => {
    if (busy !== null) return;
    setPreview(null); setImportPath(null); setAcknowledged(false);
  };

  const saveWorkspace = async ({ profileIds }: ExportRequest) => {
    const date = new Date().toISOString().slice(0, 10);
    const path = await saveDialog({
      defaultPath: `niuniu-${profileIds ? "profiles" : "workspace"}-${date}.zip`,
      filters: [{ name: "ZIP", extensions: ["zip"] }],
      title: profileIds ? t("workspaceTransfer.selectedDialog", { count: profileIds.length }) : t("workspaceTransfer.exportDialog"),
    });
    if (typeof path !== "string") return;
    setBusy("export");
    const bytes = profileIds ? await workspaceExport(path, profileIds) : await workspaceBackup(path);
    toast.ok(t("workspaceTransfer.exported", { size: formatBytes(bytes) }));
  };

  const exportWorkspace = async (full: boolean) => {
    if (operation.current || blocked) return;
    // Snapshot before any native dialog/await; a later selection cannot
    // change this operation or silently turn it into a full-workspace ZIP.
    const profileIds = full ? null : [...useProfile.getState().selected];
    if (profileIds?.length === 0) { toast.err(t("workspaceTransfer.selectFirst")); return; }
    operation.current = true;
    setBusy("checking");
    let waiting = false;
    try {
      const running = (await processList()).filter(({ profile_id }) => profileIds === null || profileIds.includes(profile_id));
      if (running.length > 0) {
        setRunningCount(running.length); setPendingExport({ profileIds }); waiting = true; return;
      }
      await saveWorkspace({ profileIds });
    } catch (e) { toast.err(String(e)); }
    finally { setBusy(null); if (!waiting) operation.current = false; }
  };

  const cancelPendingExport = () => {
    if (busy !== null) return;
    setPendingExport(null); setRunningCount(0); operation.current = false;
  };

  const closeProfilesAndExport = async () => {
    if (!pendingExport || busy !== null) return;
    const request = pendingExport;
    const participates = (id: string) => request.profileIds === null || request.profileIds.includes(id);
    setBusy("closing");
    try {
      const running = (await processList()).filter(({ profile_id }) => participates(profile_id));
      await Promise.all(running.map(({ profile_id }) => processKill(profile_id)));
      const deadline = Date.now() + 12_000;
      while ((await processList()).some(({ profile_id }) => participates(profile_id))) {
        if (Date.now() >= deadline) throw new Error(t("workspaceTransfer.closeTimeout"));
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      }
      await saveWorkspace(request);
    } catch (e) { toast.err(String(e)); }
    finally { setBusy(null); setPendingExport(null); setRunningCount(0); operation.current = false; }
  };

  const chooseImport = async (fullRestore: boolean) => {
    if (operation.current || blocked) return;
    operation.current = true; setBusy("preview");
    try {
      const path = await open({ multiple: false, directory: false, filters: [{ name: "ZIP", extensions: ["zip"] }], title: t("workspaceTransfer.importDialog") });
      if (typeof path !== "string") return;
      const next = await workspacePreview(path);
      if (fullRestore && next.scope !== "workspace") throw new Error(t("workspaceTransfer.profileRestoreRejected"));
      setRestore(fullRestore); setAcknowledged(false); setPreview(next); setImportPath(path);
    } catch (e) { toast.err(String(e)); }
    finally { setBusy(null); operation.current = false; }
  };

  const importWorkspace = async () => {
    if (!importPath || !preview || operation.current || (needsAcknowledgement && !acknowledged)) return;
    operation.current = true; setBusy("import");
    try {
      const report = restore
        ? await workspaceRestore(importPath, preview.archive_sha256)
        : await workspaceImport(importPath, acknowledged && conflicts.length > 0, preview.archive_sha256);
      toast.ok(t("workspaceTransfer.imported", { files: report.files, size: formatBytes(report.bytes), portableCookies: report.portable_cookie_profiles }));
      if (report.backup_path) toast.ok(t("workspaceTransfer.backupSaved", { path: report.backup_path }));
      setPreview(null); setImportPath(null); setAcknowledged(false);
      window.setTimeout(() => window.location.reload(), 900);
    } catch (e) { toast.err(String(e)); }
    finally { setBusy(null); operation.current = false; }
  };

  const rows = preview ? [
    [t("workspaceTransfer.configFiles"), preview.config_files],
    [t("workspaceTransfer.profileFiles"), preview.profiles],
    [t("workspaceTransfer.userDataFiles"), preview.user_data_files],
    [t("workspaceTransfer.portableCookieFiles"), preview.portable_cookie_files],
    [t("workspaceTransfer.extensionFiles"), preview.extensions_files],
    [t("workspaceTransfer.trashFiles"), preview.trash_files],
  ] as const : [];

  // Keep one operation owner even when clearing selection hides the export
  // control. Pending confirmation, selection snapshots and dialogs survive.
  const exportButton = (
      <span title={selected.size === 0 ? t("workspaceTransfer.selectFirst") : t("workspaceTransfer.exportTitle")}>
        <Button variant="neutral" mode="stroke" size={children ? "2xsmall" : "small"} leftIcon={<DownloadIcon className="size-4" />} onClick={() => exportWorkspace(false)} isLoading={busy === "export"} disabled={blocked || selected.size === 0}>{t("workspaceTransfer.exportButton", { count: selected.size })}</Button>
      </span>
  );
  const importButton = <Button variant="neutral" mode="stroke" size="small" leftIcon={<UploadIcon className="size-4" />} onClick={() => chooseImport(false)} isLoading={busy === "preview"} disabled={blocked} title={t("workspaceTransfer.importTitle")}>{t("workspaceTransfer.importButton")}</Button>;
  const backupTools = (
      <details className="relative">
        <summary className="cursor-pointer whitespace-nowrap rounded-lg px-2 py-2 text-paragraph-xs text-text-sub-600 focus-visible:outline focus-visible:outline-2">{t("workspaceTransfer.fullTools")}</summary>
        <div className="absolute right-0 z-20 flex min-w-52 flex-col gap-2 rounded-lg border border-stroke-soft-200 bg-bg-white-0 p-3 shadow-lg">
          <Button variant="neutral" mode="stroke" size="small" onClick={() => exportWorkspace(true)} disabled={blocked}>{t("workspaceTransfer.fullBackup")}</Button>
          <Button variant="neutral" mode="stroke" size="small" onClick={() => chooseImport(true)} disabled={blocked}>{t("workspaceTransfer.fullRestore")}</Button>
        </div>
      </details>
  );
  return <>
    {children ? children({ exportButton, importButton, backupTools }) : (
      <div className="flex items-center gap-2" aria-busy={busy !== null}>
        {exportButton}{importButton}{backupTools}
      </div>
    )}
    {pendingExport && <DialogModal open onClose={cancelPendingExport} title={t("workspaceTransfer.closeProfilesTitle")} confirmLabel={t("workspaceTransfer.closeProfilesConfirm")} cancelLabel={t("confirm.cancel")} onConfirm={closeProfilesAndExport} onCancel={cancelPendingExport} isDisabled={busy !== null}>
      <div className="w-[min(460px,80vw)] py-4 text-paragraph-sm text-text-sub-600">{t("workspaceTransfer.closeProfilesHelp", { count: runningCount })}</div>
    </DialogModal>}
    {preview && <DialogModal open onClose={closePreview} title={restore ? t("workspaceTransfer.fullRestore") : t("workspaceTransfer.previewTitle")} confirmLabel={restore ? t("workspaceTransfer.fullRestore") : t("workspaceTransfer.confirmImport")} cancelLabel={t("confirm.cancel")} onConfirm={importWorkspace} onCancel={closePreview} isDisabled={busy !== null || (needsAcknowledgement && !acknowledged)}>
      <div className="flex max-h-[65vh] w-[min(460px,80vw)] flex-col gap-3 overflow-y-auto py-4">
        <div className="rounded-lg bg-bg-weak-50 p-3 text-paragraph-xs text-text-sub-600">{restore ? t("workspaceTransfer.previewHelp") : t("workspaceTransfer.mergeHelp")}</div>
        <div className="grid grid-cols-2 gap-x-5 gap-y-2 text-paragraph-sm">
          <span className="text-text-soft-400">{t("workspaceTransfer.archiveVersion")}</span><span className="text-right text-text-strong-950">v{preview.version}</span>
          <span className="text-text-soft-400">{t("workspaceTransfer.integrity")}</span><span className="text-right text-text-strong-950">{preview.integrity_verified ? t("workspaceTransfer.integrityVerified") : t("workspaceTransfer.integrityUnavailable")}</span>
          {rows.map(([label, count]) => <span key={label} className="contents"><span className="text-text-soft-400">{label}</span><span className="text-right text-text-strong-950">{count}</span></span>)}
          <span className="border-t border-stroke-soft-200 pt-2 text-text-soft-400">{t("workspaceTransfer.totalFiles")}</span><span className="border-t border-stroke-soft-200 pt-2 text-right text-text-strong-950">{preview.files}</span>
          <span className="text-text-soft-400">{t("workspaceTransfer.totalSize")}</span><span className="text-right text-text-strong-950">{formatBytes(preview.bytes)}</span>
        </div>
        <ul className="m-0 max-h-40 list-none overflow-y-auto p-0 text-paragraph-xs" aria-label={t("workspaceTransfer.profileFiles")}>
          {preview.profile_entries.map((entry) => <li key={entry.id} className="break-words py-1 text-text-sub-600">
            {entry.name} <span className="text-text-soft-400">({entry.id})</span>
            {!restore && entry.conflict && <span className="ml-2 text-error-base">{t("workspaceTransfer.conflict")}</span>}
          </li>)}
        </ul>
        {needsAcknowledgement && <label className="flex cursor-pointer items-start gap-2 rounded-lg bg-bg-weak-50 p-3 text-paragraph-xs text-text-sub-600">
          <input type="checkbox" checked={acknowledged} disabled={busy !== null} onChange={(e) => setAcknowledged(e.target.checked)} />
          <span>{restore ? t("workspaceTransfer.restoreConsent") : t("workspaceTransfer.overwriteConsent", { count: conflicts.length })}</span>
        </label>}
      </div>
    </DialogModal>}
  </>;
}
