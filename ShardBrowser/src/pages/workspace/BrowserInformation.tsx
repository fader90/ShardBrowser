import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useProfile } from "../../entities/profile";
import { accountsList, type AccountSummary, type TotpCode } from "../../entities/profile/model/accounts";
import { useT } from "../../shared/i18n";
import { clip } from "../../shared/lib/clipboard";
import { useStoreChanged } from "../../shared/hooks/useStoreChanged";
import { loginWebsiteAccount, useBrowserMeasurements } from "./browserMeasurements";
import "./browser-information.css";

export function BrowserInformation({ profileId, overview = false, onLogin }: {
  profileId: string; overview?: boolean; onLogin?: (account: AccountSummary) => Promise<string>;
}) {
  const t = useT();
  const profile = useProfile(s => s.profiles.find(p => p.id === profileId));
  const since = useProfile(s => s.running[profileId]);
  const sample = useBrowserMeasurements(s => s.byProfile[profileId]);
  const refresh = useBrowserMeasurements(s => s.refresh);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [accountError, setAccountError] = useState("");
  const [version, setVersion] = useState(0);
  const [code, setCode] = useState<{ id: string; value: TotpCode } | null>(null);
  const [working, setWorking] = useState("");
  const [result, setResult] = useState("");
  useStoreChanged(() => setVersion(v => v + 1));
  useEffect(() => {
    let cancelled = false;
    setAccounts([]); setCode(null); setAccountError(""); setResult("");
    accountsList(profileId).then(value => { if (!cancelled) setAccounts(value); }).catch(e => { if (!cancelled) setAccountError(String(e)); });
    return () => { cancelled = true; };
  }, [profileId, version]);
  useEffect(() => {
    if (!code) return;
    const timeout = setTimeout(() => setCode(null), Math.max(0, (code.value.generatedAt + code.value.remaining)*1000 - Date.now()));
    return () => clearTimeout(timeout);
  }, [code]);
  if (!profile) return null;
  const env = since ? sample?.environment.data : undefined;
  const network = since ? sample?.network.data : undefined;
  const services = since ? sample?.services.data : undefined;
  const loginLabels: Record<string,string> = { loggedIn:t("accounts.loggedIn"), loggedOut:t("accounts.loggedOut"), challenge:t("accounts.challenge"), unsupported:t("accounts.unsupported") };
  const serviceLabels: Record<string,string> = { translation:t("accounts.service.translation"),ai:t("accounts.service.ai"),sync:t("accounts.service.sync") };
  const statusLabels: Record<string,string> = { ok:t("accounts.serviceStatus.ok"),error:t("accounts.serviceStatus.error"),disabled:t("accounts.serviceStatus.disabled"),direct:t("accounts.serviceStatus.direct"),unconfigured:t("accounts.serviceStatus.unconfigured") };
  const loginResults: Record<string,string> = {
    submitted:t("accounts.loginResult.submitted"),filled:t("accounts.loginResult.filled"),alreadyFilled:t("accounts.loginResult.alreadyFilled"),noLoginForm:t("accounts.loginResult.noLoginForm"),originMismatch:t("accounts.loginResult.originMismatch"),verificationRequired:t("accounts.loginResult.verificationRequired"),
  };
  const row = (name: string, value: string | number | null | undefined) => <div key={name}><dt>{name}</dt><dd>{value || t("accounts.empty")}</dd></div>;
  const state = (name: "environment" | "network" | "services") => !since ? t("accounts.stopped") : sample?.[name]?.loading ? t("accounts.detecting") : sample?.[name]?.error || t("accounts.detecting");
  return <section className={`browser-information ${overview ? "is-overview" : ""}`} aria-label={t("accounts.observed")}>
    <header><h3>{overview ? t("accounts.profile") : t("accounts.observed")}</h3><button type="button" disabled={!since} onClick={() => { refresh(); setVersion(v => v + 1); }}>{t("accounts.refresh")}</button></header>
    {overview && <dl className="browser-info-profile">
      {row(t("accounts.profile"), profile.name)}{row("ID",profile.id)}{row(t("accounts.group"),profile.folder || t("accounts.ungrouped"))}
      {row(t("accounts.started"),since ? new Date(since).toLocaleString() : t("workspace.stopped"))}
      {row(t("accounts.notes"),profile.notes)}{row(t("accounts.tags"),profile.tags.join(" · "))}
    </dl>}
    <div className="browser-info-block"><h4>{t("accounts.loginStatus")}</h4>
      <strong>{env ? loginLabels[env.login] || t("accounts.unsupported") : state("environment")}</strong>
      {env && <><small>{env.platform || env.title} · {new Date(env.measuredAt).toLocaleTimeString()}</small>{env.evidence && <small>{env.evidence}</small>}</>}
    </div>
    <div className="browser-info-block"><h4>{t("accounts.network")}</h4>
      <p>{profile.proxy_id ? t("accounts.configuredProxy") : t("accounts.direct")}</p>
      {network ? <dl>{row(t("accounts.ip"),network.ip)}{row(t("accounts.location"),[network.country,network.region,network.city].filter(Boolean).join(" · "))}{row(t("accounts.timezone"),network.timezone)}{row(t("accounts.source"),network.source)}{row(t("accounts.checked"),new Date(network.measuredAt).toLocaleTimeString())}</dl> : <p className="browser-info-status" role="status">{state("network")}</p>}
    </div>
    <details className="browser-info-block" open={overview}><summary>{t("accounts.observed")}</summary>
      {env ? <dl>{row(t("accounts.browserVersion"),env.browserVersion)}{row(t("accounts.os"),env.os)}{row(t("accounts.language"),env.languages.join(", "))}{row(t("accounts.timezone"),env.timezone)}{row(t("accounts.localTime"),env.localTime)}{row(t("accounts.screen"),`${env.screen.width} × ${env.screen.height} · ${env.screen.dpr}×`)}{row("CPU / RAM",`${env.hardwareConcurrency} / ${env.deviceMemory ?? "—"} GB`)}{row("User-Agent",env.userAgent)}</dl> : <p role="status">{state("environment")}</p>}
    </details>
    <div className="browser-info-block"><h4>{t("accounts.service")}</h4>
      {services?.connections.length ? <dl>{services.connections.map(service => row(serviceLabels[service.key] || service.key,`${statusLabels[service.status] || service.status}${service.latencyMs != null ? ` · ${service.latencyMs} ms` : ""}${service.url ? ` · ${service.url}` : ""}${service.error ? ` · ${service.error}` : ""}`))}</dl>
        : <p role="status">{services ? t("accounts.serviceUnknown") : state("services")}</p>}
      {services?.measuredAt && <small>{t("accounts.checked")} · {new Date(services.measuredAt).toLocaleTimeString()}</small>}
    </div>
    <div className="browser-info-block"><h4>{t("accounts.loginReady")}</h4>
      {accountError && <p role="alert">{accountError}</p>}
      {!accounts.length && <p>{t("accounts.none")}</p>}
      {accounts.map(account => <div className="browser-info-account" key={account.id}>
        <strong>{account.platform}</strong><small>{account.username || new URL(account.url).hostname}</small>
        <div>{<button type="button" disabled={!!working || !since} onClick={async () => {
          setWorking(account.id); setResult(""); try { setResult(await (onLogin ? onLogin(account) : loginWebsiteAccount(profileId, account.id, account.url))); refresh(); } catch(e) { setResult(String(e)); } finally { setWorking(""); }
        }}>{t("accounts.login")}</button>}
        {account.hasTotp && <button type="button" disabled={!!working} onClick={async () => {
          setWorking(account.id); try { const value = await invoke<TotpCode>("profile_account_totp", { profileId, accountId: account.id }); setCode({ id: account.id, value }); await clip.write(value.code); } catch(e) { setResult(String(e)); } finally { setWorking(""); }
        }}>2FA · {t("accounts.copy")}</button>}</div>
        {code?.id === account.id && <output>{code.value.code}</output>}
      </div>)}
      {result && <p role="status">{loginResults[result] || result}</p>}
    </div>
  </section>;
}
