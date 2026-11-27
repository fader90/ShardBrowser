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

export function App() {
  const section = useNav((s) => s.section);
  const layout = useWorkspace((s) => s.layout);
  const focused = useWorkspace((s) => s.focused) && section === "workspace";

  useLauncherWarning();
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
        <AppShell navigationHidden={section === "workspace" && (focused || !layout.navigation)} focused={focused}>
          {section === "workspace" && <WorkspacePage />}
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
