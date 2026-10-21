import { useState } from "react";
import { open, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Button, DialogModal } from "@proxyshard/shardx-ui-kit";
import { DownloadIcon, UploadIcon } from "../../../shared/icons";
import { toast } from "../../../shared/model/toast";
import { useT } from "../../../shared/i18n";
import { processKill, processList, workspaceExport, workspaceImport, workspacePreview, type WorkspacePreview } from "../../../entities/profile";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

export function WorkspaceTransfer() {
  const t = useT();
  const [busy, setBusy] = useState<"closing" | "export" | "preview" | "import" | null>(null);
  const [preview, setPreview] = useState<WorkspacePreview | null>(null);
  const [importPath, setImportPath] = useState<string | null>(null);
  const [runningCount, setRunningCount] = useState(0);
  const closePreview = () => { setPreview(null); setImportPath(null); };

  const saveWorkspace = async () => {
    const date = new Date().toISOString().slice(0, 10);
    const path = await saveDialog({ defaultPath: "niuniu-workspace-" + date + ".zip", filters: [{ name: "ZIP", extensions: ["zip"] }], title: t("workspaceTransfer.exportDialog") });
    if (typeof path !== "string") return;
    setBusy("export");
    try { toast.ok(t("workspaceTransfer.exported", { size: formatBytes(await workspaceExport(path)) })); }
    catch (e) { toast.err(String(e)); }
    finally { setBusy(null); }
  };

  const exportWorkspace = async () => {
    try {
      const running = await processList();
      if (running.length > 0) {
        setRunningCount(running.length);
        return;
      }
      await saveWorkspace();
    } catch (e) { toast.err(String(e)); }
  };

  const closeProfilesAndExport = async () => {
    setBusy("closing");
    try {
      const running = await processList();
      await Promise.all(running.map(({ profile_id }) => processKill(profile_id)));
      const deadline = Date.now() + 12_000;
      while ((await processList()).length > 0) {
        if (Date.now() >= deadline) throw new Error(t("workspaceTransfer.closeTimeout"));
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      }
      setRunningCount(0);
      setBusy(null);
      await saveWorkspace();
    } catch (e) {
      setBusy(null);
      toast.err(String(e));
    }
  };

  const chooseImport = async () => {
    const path = await open({ multiple: false, directory: false, filters: [{ name: "ZIP", extensions: ["zip"] }], title: t("workspaceTransfer.importDialog") });
    if (typeof path !== "string") return;
    setBusy("preview");
    try { setPreview(await workspacePreview(path)); setImportPath(path); }
    catch (e) { toast.err(String(e)); }
    finally { setBusy(null); }
  };

  const importWorkspace = async () => {
    if (!importPath) return;
    setBusy("import");
    try {
      const report = await workspaceImport(importPath);
      toast.ok(t("workspaceTransfer.imported", { files: report.files, size: formatBytes(report.bytes), portableCookies: report.portable_cookie_profiles }));
      closePreview();
      window.setTimeout(() => window.location.reload(), 900);
    } catch (e) { toast.err(String(e)); }
    finally { setBusy(null); }
  };

  const rows = preview ? [
    [t("workspaceTransfer.configFiles"), preview.config_files],
    [t("workspaceTransfer.profileFiles"), preview.profiles],
    [t("workspaceTransfer.userDataFiles"), preview.user_data_files],
    [t("workspaceTransfer.portableCookieFiles"), preview.portable_cookie_files],
    [t("workspaceTransfer.extensionFiles"), preview.extensions_files],
    [t("workspaceTransfer.trashFiles"), preview.trash_files],
  ] as const : [];

  return <>
    <div className="flex items-center gap-2">
      <Button variant="neutral" mode="stroke" size="small" leftIcon={<DownloadIcon className="size-4" />} onClick={exportWorkspace} isLoading={busy === "export"} disabled={busy !== null} title={t("workspaceTransfer.exportTitle")}>{t("workspaceTransfer.exportButton")}</Button>
      <Button variant="neutral" mode="stroke" size="small" leftIcon={<UploadIcon className="size-4" />} onClick={chooseImport} isLoading={busy === "preview"} disabled={busy !== null} title={t("workspaceTransfer.importTitle")}>{t("workspaceTransfer.importButton")}</Button>
    </div>
    {runningCount > 0 && <DialogModal open onClose={() => setRunningCount(0)} title={t("workspaceTransfer.closeProfilesTitle")} confirmLabel={t("workspaceTransfer.closeProfilesConfirm")} cancelLabel={t("confirm.cancel")} onConfirm={closeProfilesAndExport} onCancel={() => setRunningCount(0)} isDisabled={busy === "closing"}>
      <div className="w-[460px] py-4 text-paragraph-sm text-text-sub-600">{t("workspaceTransfer.closeProfilesHelp", { count: runningCount })}</div>
    </DialogModal>}
    {preview && <DialogModal open onClose={closePreview} title={t("workspaceTransfer.previewTitle")} confirmLabel={t("workspaceTransfer.confirmImport")} cancelLabel={t("confirm.cancel")} onConfirm={importWorkspace} onCancel={closePreview} isDisabled={busy !== null}>
      <div className="flex w-[460px] flex-col gap-3 py-4">
        <div className="rounded-lg bg-bg-weak-50 p-3 text-paragraph-xs text-text-sub-600">{t("workspaceTransfer.previewHelp")}</div>
        <div className="grid grid-cols-2 gap-x-5 gap-y-2 text-paragraph-sm">
          <span className="text-text-soft-400">{t("workspaceTransfer.archiveVersion")}</span><span className="text-right text-text-strong-950">v{preview.version}</span>
          <span className="text-text-soft-400">{t("workspaceTransfer.integrity")}</span><span className="text-right text-text-strong-950">{preview.integrity_verified ? t("workspaceTransfer.integrityVerified") : t("workspaceTransfer.integrityUnavailable")}</span>
          {rows.map(([label, count]) => <span key={label} className="contents"><span className="text-text-soft-400">{label}</span><span className="text-right text-text-strong-950">{count}</span></span>)}
          <span className="border-t border-stroke-soft-200 pt-2 text-text-soft-400">{t("workspaceTransfer.totalFiles")}</span><span className="border-t border-stroke-soft-200 pt-2 text-right text-text-strong-950">{preview.files}</span>
          <span className="text-text-soft-400">{t("workspaceTransfer.totalSize")}</span><span className="text-right text-text-strong-950">{formatBytes(preview.bytes)}</span>
        </div>
      </div>
    </DialogModal>}
  </>;
}
