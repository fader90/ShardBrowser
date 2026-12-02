import { useEffect } from "react";
import "./browsers.css";
import { Topbar } from "../../shared/ui/Topbar";
import { useStoreChanged } from "../../shared/hooks/useStoreChanged";
import { useProfile } from "../../entities/profile";
import { useT } from "../../shared/i18n";
import { BrowsersMetrics } from "../../widgets/ProfileTable/BrowsersMetrics";
import { FolderTabs } from "../../widgets/ProfileTable/FolderTabs";
import { ProfileToolbar } from "../../widgets/ProfileTable/ProfileToolbar";
import { ProfileTable } from "../../widgets/ProfileTable/ProfileTable";
import {
  ProfileTemplatePicker,
  ProfileFolderModal,
  ProfileQuickEdit,
  BulkActionsBar,
  NewProfileButton,
  WorkspaceTransfer,
} from "../../features/manage-profiles";

export function BrowsersPage() {
  const t = useT();
  const init = useProfile((s) => s.init);
  const reload = useProfile((s) => s.reload);
  const startProcessPolling = useProfile((s) => s.startProcessPolling);

  useEffect(() => { init(); }, [init]);
  // Poll real child-process status (anchors the uptime clock, refreshes totals).
  useEffect(() => startProcessPolling(), [startProcessPolling]);
  // Pick up profiles/proxies created via the automation API or MCP live.
  useStoreChanged(reload);

  return (
    <WorkspaceTransfer>{({ exportButton, importButton, backupTools }) => (
      <section className="browser-management flex flex-col">
        <Topbar title={t("browsers.title")} actions={<>{importButton}<NewProfileButton /></>} />
        <BrowsersMetrics />
        <div className="profile-list-toolbar">
          <div className="profile-folder-tabs"><FolderTabs /></div>
          <ProfileToolbar backupTools={backupTools} />
        </div>
        <div className="profile-bulk-slot"><BulkActionsBar exportZipAction={exportButton} /></div>
        <ProfileTable />

        <ProfileTemplatePicker />
        <ProfileFolderModal />
        <ProfileQuickEdit />
      </section>
    )}</WorkspaceTransfer>
  );
}
