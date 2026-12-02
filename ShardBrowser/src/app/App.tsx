import { TitleBar } from "../widgets/TitleBar/TitleBar";
import { AppShell } from "../widgets/AppShell/AppShell";
import { FirstRunGate } from "../widgets/FirstRunGate/FirstRunGate";
import { ToastHost } from "../widgets/ToastHost/ToastHost";
import { ConfirmHost } from "../widgets/ConfirmHost/ConfirmHost";
import { HelperWatcher } from "../widgets/HelperWatcher";
import { BrowsersPage } from "../pages/browsers";
import { ProxiesPage } from "../pages/proxies";
import { FingerprintsPage } from "../pages/fingerprints";
import { ExtensionsPage } from "../pages/extensions";
import { BookmarksPage } from "../pages/bookmarks";
import { TrashPage } from "../pages/trash";
import { SettingsPage } from "../pages/settings";
import { PatchLogPage } from "../pages/patchlog";
import { WorkspacePage } from "../pages/workspace";
import { useNav } from "../shared/model/navigation";
import { useLauncherWarning } from "../shared/hooks/useLauncherWarning";
import { WhatsNewGate } from "../widgets/WhatsNewGate";
import { useWorkspace } from "../pages/workspace/state";
import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useProfile } from "../entities/profile";

export function App() {
  const section = useNav((s) => s.section);
  const layout = useWorkspace((s) => s.layout);
  const focused = useWorkspace((s) => s.focused) && section === "workspace";

  useLauncherWarning();
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<{ profileId: string; unread: number }>("profile-unread", ({ payload }) => {
      if (!payload || typeof payload.profileId !== "string" || !Number.isInteger(payload.unread) || payload.unread < 0 || payload.unread > 9999) return;
      useProfile.getState().receiveUnread(payload.profileId, payload.unread);
    }).then(unlisten => { if (disposed) unlisten(); else stop = unlisten; }).catch(() => {});
    return () => { disposed = true; stop?.(); };
  }, []);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<string>("workspace-native-focus", ({ payload }) => {
      if (typeof payload !== "string" || !payload) return;
      useWorkspace.getState().setActiveId(payload);
      useNav.getState().setSection("workspace");
    }).then((stop) => { if (disposed) stop(); else unlisten = stop; });
    return () => { disposed = true; unlisten?.(); };
  }, []);

  return (
    <>
      <TitleBar />
      <HelperWatcher />
      <WhatsNewGate />
      <FirstRunGate>
        <AppShell navigationHidden={section === "workspace" && (focused || !layout.navigation)} focused={focused} headerHidden={section === "workspace" && !layout.header}>
          <WorkspacePage foreground={section === "workspace"} />
          {section === "browsers" && <BrowsersPage />}
          {section === "proxies" && <ProxiesPage />}
          {section === "fingerprints" && <FingerprintsPage />}
          {section === "extensions" && <ExtensionsPage />}
          {section === "bookmarks" && <BookmarksPage />}
          {section === "trash" && <TrashPage />}
          {section === "patchlog" && <PatchLogPage />}
          {section === "settings" && <SettingsPage />}
        </AppShell>
        <ToastHost />
        <ConfirmHost />
      </FirstRunGate>
    </>
  );
}
