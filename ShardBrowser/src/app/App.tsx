import { TitleBar } from "../widgets/TitleBar/TitleBar";
import { Sidebar } from "../widgets/Sidebar/Sidebar";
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
import { LicenseNotice } from "../widgets/LicenseNotice/LicenseNotice";
import { WhatsNewGate } from "../widgets/WhatsNewGate";
import packageInfo from "../../package.json";

export function App() {
  const section = useNav((s) => s.section);

  useLauncherWarning();

  return (
    <>
      <TitleBar />
      <HelperWatcher />
      <WhatsNewGate />
      <FirstRunGate>
        {section === "workspace" ? <div style={{ paddingTop: "var(--titlebar-h)" }}><WorkspacePage /></div> : <div
          className="grid overflow-hidden bg-bg-weak-50 [grid-template-columns:240px_1fr] [@media(min-width:1700px)]:[grid-template-columns:280px_1fr]"
          style={{ height: "100vh", paddingTop: "var(--titlebar-h)" }}
        >
          <Sidebar />
          <main className="overflow-y-auto px-7 py-6">
            <LicenseNotice />
            {section === "browsers" && <BrowsersPage />}
            {section === "proxies" && <ProxiesPage />}
            {section === "fingerprints" && <FingerprintsPage />}
            {section === "extensions" && <ExtensionsPage />}
            {section === "bookmarks" && <BookmarksPage />}
            {section === "trash" && <TrashPage />}
            {section === "patchlog" && <PatchLogPage />}
            {section === "settings" && <SettingsPage />}
          </main>
          <div
            aria-label={`niuniu version ${packageInfo.version}`}
            className="pointer-events-none fixed bottom-2 right-3 z-10 select-none text-[11px] text-text-soft-400"
          >
            v{packageInfo.version}
          </div>
        </div>}
        <ToastHost />
        <ConfirmHost />
      </FirstRunGate>
    </>
  );
}
