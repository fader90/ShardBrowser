import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../../shared/i18n";
import { clip } from "../../../shared/lib/clipboard";
import { platforms, type PlatformAccount, type TotpCode } from "../../../entities/profile/model/accounts";
import "./accounts.css";

export function TotpPreview({ secret }: { secret: string }) {
  const t = useT();
  const [sample, setSample] = useState<TotpCode | null>(null);
  const [verify, setVerify] = useState("");
  const [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    const request = ++generation.current;
    setSample(null); setError("");
    if (!secret.trim()) return;
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    const update = async () => {
      try {
        const result = await invoke<TotpCode>("account_totp_preview", { secret, verify: verify.trim() || null });
        if (!cancelled && request === generation.current) { setSample(result); setError(""); }
      } catch (e) { if (!cancelled && request === generation.current) { setSample(null); setError(String(e)); } }
      if (!cancelled) timer = setTimeout(update, 1000);
    };
    timer = setTimeout(update, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [secret, verify]);
  return <div className="account-totp">
    {sample && <div><output aria-label={t("accounts.code")}>{sample.code}</output><small>{sample.remaining}s</small>
      <button type="button" onClick={() => void clip.write(sample.code)}>{t("accounts.copy")}</button></div>}
    <label className="account-field">{t("accounts.verify")}<input inputMode="numeric" maxLength={8} value={verify} autoComplete="off" onChange={e => setVerify(e.target.value)} /></label>
    {sample?.valid !== null && sample && <span role="status">{sample.valid ? t("accounts.valid") : t("accounts.invalid")}</span>}
    {error && <p className="account-error" role="alert">{error}</p>}
  </div>;
}

export function AccountEditor({ value, onChange }: { value: PlatformAccount[]; onChange: (value: PlatformAccount[]) => void }) {
  const t = useT();
  const [platform, setPlatform] = useState(platforms[0].name);
  const change = (id: string, patch: Partial<PlatformAccount>) => onChange(value.map(a => a.id === id ? { ...a, ...patch } : a));
  return <section className="account-editor" aria-label={t("accounts.title")}>
    <header><div><h3>{t("accounts.title")}</h3><p>{t("accounts.help")}</p></div>
      <div><select aria-label={t("accounts.platform")} value={platform} onChange={e => setPlatform(e.target.value)}>
        {platforms.map(p => <option key={p.name}>{p.name}</option>)}<option value="Custom">{t("accounts.custom")}</option>
      </select><button type="button" disabled={value.length >= 50} onClick={() => {
        const selected = platforms.find(p => p.name === platform);
        onChange([...value, { id: crypto.randomUUID(), platform, url: selected?.url ?? "", username: "", password: "", totpSecret: "", autoLogin: false }]);
      }}>＋ {t("accounts.add")}</button></div>
    </header>
    {value.map(account => <fieldset className="account-card" key={account.id}>
      <legend>{account.platform}</legend>
      <div className="account-fields">
        <label className="account-field">{t("accounts.website")}<input type="url" value={account.url} onChange={e => change(account.id, { url: e.target.value })} /></label>
        <label className="account-field">{t("accounts.username")}<input value={account.username} autoComplete="off" onChange={e => change(account.id, { username: e.target.value })} /></label>
        <label className="account-field">{t("accounts.password")}<input type="password" value={account.password} autoComplete="new-password" onChange={e => change(account.id, { password: e.target.value })} /></label>
        <label className="account-field">{t("accounts.secret")}<input type="password" value={account.totpSecret} autoComplete="off" onChange={e => change(account.id, { totpSecret: e.target.value })} /></label>
      </div>
      {account.totpSecret.trim() && <TotpPreview secret={account.totpSecret} />}
      <footer><label><input type="checkbox" checked={account.autoLogin} onChange={e => change(account.id, { autoLogin: e.target.checked })} /> {t("accounts.autoLogin")}</label>
        <button type="button" onClick={() => onChange(value.filter(a => a.id !== account.id))}>{t("accounts.remove")}</button></footer>
    </fieldset>)}
  </section>;
}
