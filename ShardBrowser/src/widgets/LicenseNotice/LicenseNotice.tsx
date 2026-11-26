import { useEffect, useState } from "react";
import { licenseStatus, licenseStateText, type LicenseStatus } from "../../entities/license";
import { useNav } from "../../shared/model/navigation";
import { useT } from "../../shared/i18n";

/** Inform without blocking access to profiles, backups, and running browsers. */
export function LicenseNotice() {
  const t = useT();
  const setSection = useNav(s => s.setSection);
  const [info, setInfo] = useState<LicenseStatus | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let gone = false;
    const load = () => licenseStatus().then(value => { if (!gone) { setInfo(value); setError(false); } })
      .catch(() => { if (!gone) setError(true); });
    void load();
    const timer = window.setInterval(load, 60000);
    window.addEventListener("license-changed", load);
    return () => { gone = true; window.clearInterval(timer); window.removeEventListener("license-changed", load); };
  }, []);
  if (!error && (!info || info.can_launch)) return null;
  return (
    <aside className="app-license-notice" aria-label={t("license.title")}>
      <span>{error ? t("license.checkError") : licenseStateText(info!.state)} {t("license.restricted")}</span>
      <button type="button" onClick={() => setSection("settings")}>{t("license.manage")}</button>
    </aside>
  );
}
