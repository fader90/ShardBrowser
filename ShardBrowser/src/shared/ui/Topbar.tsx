import { useEffect, useState } from "react";
import { Breadcrumb, Input } from "@proxyshard/shardx-ui-kit";
import { SearchIcon } from "../icons";
import { useT } from "../i18n";
import { licenseDomainLabel, licensePing, licenseStatus, licenseStateText, type LicenseStatus } from "../../entities/license";

/// Page header — UI-kit Breadcrumb + search Input.
export function Topbar({ crumbs, search, onSearch }: { crumbs: string[]; search: string; onSearch: (v: string) => void }) {
  const t = useT();
  const [license, setLicense] = useState<LicenseStatus | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let gone = false;
    const check = () => void licenseStatus().then(value => {
      if (gone) return;
      setLicense(value);
      if (!value.server_url) { setOnline(false); return; }
      return licensePing(value.server_url).then(() => { if (!gone) setOnline(true); }).catch(() => { if (!gone) setOnline(false); });
    }).catch(() => { if (!gone) { setLicense(null); setOnline(false); } });
    void check();
    const timer = window.setInterval(check, 15000);
    window.addEventListener("license-changed", check);
    return () => { gone = true; window.clearInterval(timer); window.removeEventListener("license-changed", check); };
  }, []);
  const expiry = license?.expires_at === null ? t("license.permanent") : license?.expires_at ? new Date(license.expires_at * 1000).toLocaleDateString() : "—";
  const licenseUnavailable = license?.state === "revoked";
  const licenseDomain = licenseDomainLabel(license?.server_url || "");
  return (
    <div className="mb-4 flex items-center justify-between gap-4">
      <Breadcrumb items={crumbs.map((c) => ({ label: c }))} />
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex items-center gap-2 text-label-xs text-text-sub-600" aria-label={t("license.title")}>
          <span className={`size-2 rounded-full ${licenseUnavailable || online === false ? "bg-error-base" : online === true ? "bg-success-base" : "bg-text-soft-400"}`} />
          {licenseDomain && <span className="rounded-4 bg-bg-weak-50 px-1.5 py-0.5 font-medium text-text-soft-400">{licenseDomain}</span>}
          <span className="max-w-[11rem] truncate">{license ? licenseStateText(license.state) : t("license.loading")}</span>
          <span className="hidden text-text-soft-400 sm:inline">{t("license.expiry")}: {expiry}</span>
          <span className="hidden text-text-soft-400 md:inline">{online === true ? t("license.serviceOnline") : online === false ? t("license.serviceOffline") : t("license.serviceChecking")}</span>
        </div>
        <div className="w-[220px]">
          <Input
          inputSize="small"
          placeholder={t("topbar.searchPlaceholder")}
          leftIcon={<SearchIcon className="size-4" />}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          />
        </div>
      </div>
    </div>
  );
}
