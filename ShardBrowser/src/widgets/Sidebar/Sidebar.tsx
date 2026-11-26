import {
  NavBrowsersIcon, RouteIcon, NavFingerprintsIcon, NavSettingsIcon,
  NavExtensionsIcon, NavBookmarksIcon, NavTrashIcon, NavPatchLogIcon,
  NavAutomationIcon, ShardLogo,
} from "../../shared/icons";
import { useNav } from "../../shared/model/navigation";
import { navigationGroups } from "../../shared/model/navigation-items";
import { useT } from "../../shared/i18n";
import { ThemeSwitch } from "../../features/ThemeSwitch";
import packageInfo from "../../../package.json";

const icons = {
  workspace: NavAutomationIcon,
  browsers: NavBrowsersIcon,
  proxies: RouteIcon,
  fingerprints: NavFingerprintsIcon,
  extensions: NavExtensionsIcon,
  bookmarks: NavBookmarksIcon,
  patchlog: NavPatchLogIcon,
  trash: NavTrashIcon,
  settings: NavSettingsIcon,
};

export function Sidebar() {
  const t = useT();
  const section = useNav((s) => s.section);
  const setSection = useNav((s) => s.setSection);
  return (
    <aside className="app-sidebar">
      <button className="app-brand" onClick={() => setSection("workspace")} aria-label={t("shell.home")}>
        <ShardLogo /><span>niuniu</span>
      </button>
      <nav className="app-navigation" aria-label={t("workspace.management")}>
        {navigationGroups.map((group) => (
          <div key={group.labelKey} className="app-nav-group" role="group" aria-label={t(group.labelKey)}>
            {group.items.map((item) => {
              const Icon = icons[item.id];
              return (
                <button key={item.id} className={`app-nav-item${section === item.id ? " is-active" : ""}`}
                  aria-current={section === item.id ? "page" : undefined} title={t(item.labelKey)} onClick={() => setSection(item.id)}>
                  <span aria-hidden="true"><Icon className="size-5" /></span><span>{t(item.labelKey)}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="app-sidebar-footer">
        <ThemeSwitch compact />
        <span className="app-version" aria-label={`niuniu version ${packageInfo.version}`}>v{packageInfo.version}</span>
      </div>
    </aside>
  );
}
