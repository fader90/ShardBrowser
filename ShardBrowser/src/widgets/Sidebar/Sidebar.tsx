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
import { useEffect, useRef, useState } from "react";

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

export function Sidebar({ integrated = false, foreground = true, navigationVisible = true, appearance = true, iconOnly = false }: { integrated?: boolean; foreground?: boolean; navigationVisible?: boolean; appearance?: boolean; iconOnly?: boolean }) {
  const t = useT();
  const section = useNav((s) => s.section);
  const setSection = useNav((s) => s.setSection);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open || !foreground) return;
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
      if (foreground) trigger.current?.focus();
    };
  }, [open, foreground]);
  useEffect(() => { if (!foreground) setOpen(false); }, [foreground]);
  const navigation = (
    <nav className="app-navigation" aria-label={t("workspace.management")}>
      {navigationGroups.map((group) => (
        <div key={group.labelKey} className="app-nav-group" role="group" aria-label={t(group.labelKey)}>
          {group.items.map((item) => {
            const Icon = icons[item.id];
            return (
              <button key={item.id} className={`app-nav-item${section === item.id ? " is-active" : ""}`}
                aria-current={section === item.id ? "page" : undefined} title={t(item.labelKey)}
                onClick={() => { setOpen(false); setSection(item.id); }}>
                <span aria-hidden="true"><Icon className="size-5" /></span><span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
  if (integrated) return (
    <div className="ws-management">
      {navigationVisible && <button ref={trigger} type="button" className="ws-management-trigger" aria-haspopup="dialog" aria-expanded={open}
        aria-label={t("workspace.management")} title={t("workspace.management")} onClick={() => setOpen(true)}>
        <NavAutomationIcon className="size-5" />{!iconOnly && <span>{t("workspace.manageShort")}</span>}
      </button>}
      {appearance && <><ThemeSwitch compact /><span className="app-version">v{packageInfo.version}</span></>}
      {open && <dialog ref={dialog} className="ws-management-dialog" aria-label={t("workspace.management")}
        onCancel={() => setOpen(false)} onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}>
        <div className="ws-management-heading"><strong>{t("workspace.management")}</strong>
          <button type="button" aria-label={t("workspace.close")} onClick={() => setOpen(false)}>×</button></div>
        {navigation}
      </dialog>}
    </div>
  );
  return (
    <aside className="app-sidebar">
      <button className="app-brand" onClick={() => setSection("workspace")} aria-label={t("shell.home")}>
        <ShardLogo /><span>{t("titleBar.appName")}</span>
      </button>
      {navigation}
      <div className="app-sidebar-footer">
        <ThemeSwitch compact />
        <span className="app-version" aria-label={`${t("titleBar.appName")} version ${packageInfo.version}`}>v{packageInfo.version}</span>
      </div>
    </aside>
  );
}
