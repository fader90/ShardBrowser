import { useEffect, useState } from "react";
import { useT } from "../../shared/i18n";
import { licenseDomainLabel, licenseExpiryText, licensePing, licenseStatus, licenseStateText, type LicenseStatus as Status } from "../../entities/license";

/** Mounted once by the window shell, including while the active page changes. */
export function LicenseStatus() {
  const t = useT();
  const [license, setLicense] = useState<Status | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let gone = false;
    let generation = 0;
    const check = async () => {
      const request = ++generation;
      const current = () => !gone && request === generation;
      try {
        const value = await licenseStatus();
        if (!current()) return;
        setLicense(value);
        setFailed(false);
        if (!value.server_url) { setOnline(false); return; }
        try { await licensePing(value.server_url); if (current()) setOnline(true); }
        catch { if (current()) setOnline(false); }
      } catch {
        if (current()) { setLicense(null); setFailed(true); setOnline(false); }
      }
    };
    void check();
    const timer = window.setInterval(check, 15000);
    window.addEventListener("license-changed", check);
    return () => { gone = true; window.clearInterval(timer); window.removeEventListener("license-changed", check); };
  }, []);
  const expiry = licenseExpiryText(license, (value) => new Date(value * 1000).toLocaleDateString());
  const domain = licenseDomainLabel(license?.server_url || "");
  const state = failed ? t("license.checkError") : license ? licenseStateText(license.state) : t("license.loading");
  const connection = online === true ? t("license.serviceOnline") : online === false ? t("license.serviceOffline") : t("license.serviceChecking");
  return (
    <div className="app-license-status" aria-label={t("license.title")}
      title={`${state} · ${t("license.expiry")}: ${expiry} · ${connection}`}>
      <span className={`app-status-dot${license?.state === "revoked" || online === false ? " is-offline" : online === true ? " is-online" : ""}`} aria-hidden="true" />
      {domain && <span className="app-license-domain">{domain}</span>}
      <span className="app-license-state" role="status">{state}</span>
      <span className="app-license-expiry">{t("license.expiry")}: {expiry}</span>
      <span className="app-license-connection">{connection}</span>
    </div>
  );
}
