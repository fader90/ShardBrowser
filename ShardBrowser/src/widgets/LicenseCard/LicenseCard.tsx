import { useEffect, useState } from "react";
import { Button } from "@proxyshard/shardx-ui-kit";
import { licenseActivate, licenseDomainLabel, licensePing, licenseRefresh, licenseStatus, licenseStateText, type LicenseStatus } from "../../entities/license";
import { Field } from "../../shared/ui/Field";
import { CopyField } from "../../shared/ui/CopyField";
import { useT, useLang } from "../../shared/i18n";

export function LicenseCard() {
  const t = useT();
  const lang = useLang(s => s.lang);
  const [info, setInfo] = useState<LicenseStatus | null>(null);
  const [server, setServer] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [serviceOnline, setServiceOnline] = useState<boolean | null>(null);
  const defaultDeviceName = info?.device_id ? `niuniu-${info.device_id.slice(-6)}` : "";
  const licenseUnavailable = info?.state === "revoked";
  const licenseDomain = licenseDomainLabel(server);
  useEffect(() => {
    let gone = false;
    licenseStatus().then(value => { if (!gone) { setInfo(value); setServer(value.server_url); setName(current => current || `niuniu-${value.device_id.slice(-6)}`); } })
      .catch(e => { if (!gone) setError(String(e)); });
    return () => { gone = true; };
  }, []);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window) || !server.trim()) return;
    let gone = false;
    const ping = () => {
      void licenseStatus().then(value => { if (!gone) setInfo(value); }).catch(() => {});
      licensePing(server).then(() => { if (!gone) setServiceOnline(true); }).catch(() => { if (!gone) setServiceOnline(false); });
    };
    void ping();
    const timer = window.setInterval(ping, 15000);
    return () => { gone = true; window.clearInterval(timer); };
  }, [server]);
  const date = (value: number | null | undefined) => value ? new Date(value * 1000).toLocaleString(lang === "zh" ? "zh-CN" : "en-US") : "—";
  const act = async (refresh: boolean) => {
    setBusy(true); setError(""); setMessage("");
    try {
      const value = refresh ? await licenseRefresh(server) : await licenseActivate(server, code, name.trim() || defaultDeviceName);
      setInfo(value);
      // Keep a manually entered endpoint visible when validation fails. A
      // successful response is the point at which the new endpoint is saved.
      if (!refresh || !value.last_error) setServer(value.server_url);
      if (!refresh) setCode("");
      if (value.last_error && !value.can_launch) setError(value.last_error);
      else if (value.last_error) setMessage(t("license.checkFailedStillValid", { error: value.last_error }));
      else setMessage(value.can_launch ? t("license.success") : t("license.restricted"));
      window.dispatchEvent(new Event("license-changed"));
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="m-0 text-paragraph-xs text-text-sub-600">{t("license.intro")}</p>
        <span className="flex shrink-0 items-center gap-1.5 text-label-xs text-text-sub-600" aria-live="polite">
          <span className={`size-2 rounded-full ${licenseUnavailable || serviceOnline === false ? "bg-error-base" : serviceOnline === true ? "bg-success-base" : "bg-text-soft-400"}`} />
          {licenseDomain && <span className="rounded-4 bg-bg-weak-50 px-1.5 py-0.5 font-medium text-text-soft-400">{licenseDomain}</span>}
          {serviceOnline === true ? t("license.serviceOnline") : serviceOnline === false ? t("license.serviceOffline") : t("license.serviceChecking")}
        </span>
      </div>
      <div className="rounded-8 bg-bg-weak-50 p-3 text-paragraph-xs text-text-sub-600">
        <p className="m-0 font-semibold text-text-strong-950">{info ? licenseStateText(info.state) : t("license.loading")}</p>
        {!server.trim() && <p role="alert" className="mb-0 mt-2 text-error-base">{t("license.serverUnconfigured")}</p>}
        {info?.last_verified_at && <dl className="mb-0 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1">
          <dt>{t("license.expiry")}</dt><dd className="m-0">{info.expires_at === null ? t("license.permanent") : date(info.expires_at)}</dd>
          <dt>{t("license.lastVerified")}</dt><dd className="m-0">{date(info.last_verified_at)}</dd>
          <dt>{t("license.upstreamProxy")}</dt><dd className="m-0">{info.upstream_proxy_enabled ? t("license.upstreamEnabled", { count: info.upstream_proxy_count }) : t("license.upstreamDisabled")}</dd>
        </dl>}
        <p className="mb-0 mt-2">{t("license.upstreamApplyHint")}</p>
      </div>
      {info?.device_id && <div><p className="mb-1 mt-0 text-label-xs text-text-sub-600">{t("license.deviceId")}</p><CopyField value={info.device_id} /></div>}
      <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); if (!busy) void act(false); }}>
        <Field label={t("license.code")} value={code} onChange={value => { setCode(value); setError(""); setMessage(""); }} type="password" required />
        <Field label={t("license.deviceName")} value={name || defaultDeviceName} onChange={value => { setName(value); setError(""); setMessage(""); }} required />
        <div className="flex gap-3">
          <Button type="submit" variant="primary" mode="filled" size="small" disabled={busy || !server.trim()}>{busy ? t("license.working") : t("license.activate")}</Button>
          <Button type="button" variant="neutral" mode="stroke" size="small" disabled={busy || !info?.last_verified_at} onClick={() => void act(true)}>{t("license.verifyNow")}</Button>
        </div>
      </form>
      {error && <p role="alert" className="m-0 text-paragraph-xs text-error-base">{error}</p>}
      {message && <p role="status" className="m-0 text-paragraph-xs text-text-sub-600">{message}</p>}
    </div>
  );
}
