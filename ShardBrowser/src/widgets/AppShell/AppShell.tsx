import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Sidebar } from "../Sidebar/Sidebar";
import { LicenseNotice } from "../LicenseNotice/LicenseNotice";
import { useNav } from "../../shared/model/navigation";
import { navigationLocation } from "../../shared/model/navigation-items";
import { useT } from "../../shared/i18n";
import "./shell.css";

export function AppShell({ children, navigationHidden = false, focused = false, headerHidden = false }: {
  children: ReactNode;
  navigationHidden?: boolean;
  focused?: boolean;
  headerHidden?: boolean;
}) {
  const t = useT();
  const section = useNav((state) => state.section);
  const location = navigationLocation(section);
  const integratedNavigation = section === "workspace";
  const main = useRef<HTMLElement>(null);
  const scrollPositions = useRef(new Map<string, { top: number; left: number }>());
  useLayoutEffect(() => useNav.subscribe((next, previous) => {
    if (next.section === previous.section || !main.current) return;
    // Read before React removes the previous page; detached WebKit nodes report 0.
    const region = main.current.querySelector<HTMLElement>("[data-scroll-region]") || main.current;
    scrollPositions.current.set(previous.section, { top: region.scrollTop, left: region.scrollLeft });
  }), []);
  useLayoutEffect(() => {
    const element = main.current!;
    const region = element.querySelector<HTMLElement>("[data-scroll-region]") || element;
    const saved = scrollPositions.current.get(section);
    region.scrollTop = saved?.top ?? 0;
    region.scrollLeft = saved?.left ?? 0;
  }, [section]);
  return (
    <div className={`app-shell${navigationHidden || integratedNavigation ? " is-navigation-hidden" : ""}${focused ? " is-focused" : ""}`} data-section={section}>
      <a href="#app-content" className="app-skip">{t("workspace.skip")}</a>
      {!navigationHidden && !integratedNavigation && <Sidebar />}
      <div className="app-shell-body">
        {!integratedNavigation && !focused && !headerHidden && <header className="app-shell-header">
          {!navigationHidden && <div className="app-location" aria-label={t("shell.location")}>
            <span>{t(location.groupKey)}</span><span aria-hidden="true">/</span><strong>{t(location.labelKey)}</strong>
            <span className="app-preview">{t("workspace.preview")}</span>
          </div>}
        </header>}
        <LicenseNotice />
        <main ref={main} id="app-content" tabIndex={-1} className={`app-main${section === "workspace" ? " app-main-workspace" : " app-page"}`}>
          {children}
        </main>
      </div>
    </div>
  );
}
