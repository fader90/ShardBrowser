import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../shared/i18n";
import { AddIcon } from "../../shared/icons";
import { useWebsiteShortcuts, orderedShortcuts, type WebsiteShortcut } from "./websiteShortcutsModel";

import { useShortcutReorder } from "./useShortcutReorder";

export { websiteShortcuts } from "./websiteShortcutsModel";

export function WebsiteMark({ site }: { site: WebsiteShortcut }) {
  if (site.id === "whatsapp") return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M20 11.7a8 8 0 0 1-11.9 7L4 20l1.3-4.1A8 8 0 1 1 20 11.7Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    <path d="m9 8 1.2 2-1 .9c.6 1.4 1.6 2.4 3 3l.9-1 2 1.2c-.2 1.5-1.2 2-2.4 1.5-2.9-1-5.3-3.4-6-6.1-.4-1.2.4-2 1.5-1.5Z" fill="currentColor" />
  </svg>;
  if (site.id === "telegram") return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="m3 11 17-7c.8-.3 1.2.1 1 1l-3 15c-.1.7-.7.9-1.2.5l-4.6-3.4-2.3 2.2c-.3.3-.6.5-.7 0l.4-4.8L18 7 7.9 13.5l-4.7-1.4c-.9-.2-.9-.7-.2-1.1Z" />
  </svg>;
  if (site.id === "instagram") return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <rect x="4" y="4" width="16" height="16" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.1" cy="6.9" r="1" fill="currentColor" stroke="none" />
  </svg>;
  if (site.id === "messenger") return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 3c-5 0-9 3.7-9 8.3 0 2.6 1.2 4.8 3.3 6.3V21l3.2-1.8c.8.2 1.6.3 2.5.3 5 0 9-3.7 9-8.2S17 3 12 3Z" />
    <path d="m6 14 5-5 3 2 4-2-5 5-3-2-4 2Z" fill={site.color} />
  </svg>;
  return <span aria-hidden="true">{site.mark}</span>;
}

export function WebsiteShortcuts({ ready, busy = false, activeUrl, onOpen }: {
  ready: boolean;
  busy?: boolean;
  activeUrl?: string;
  onOpen: (url: string) => void;
}) {
  const t = useT();
  const { custom, hidden, order, reorder, add, remove } = useWebsiteShortcuts();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const sites = useMemo(() => orderedShortcuts(custom, order, hidden), [custom, order, hidden]);
  const sorting = useShortcutReorder(sites.map(site => site.id), ids => {
    const result = reorder(ids);
    setAnnouncement(result ? t("workspace.browser.shortcut.storage") : t("workspace.browser.shortcut.reordered"));
  }, !ready || busy || open);
  const visibleSites = sorting.preview ? sorting.preview.flatMap(id => sites.find(site => site.id === id) || []) : sites;
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); trigger.current?.focus(); };
  }, [open]);
  const names: Record<string, string> = {
    whatsapp: t("workspace.browser.site.whatsapp"),
    telegram: t("workspace.browser.site.telegram"),
    google: t("workspace.browser.site.google"),
    messenger: t("workspace.browser.site.messenger"),
    instagram: t("workspace.browser.site.instagram"),
    facebook: t("workspace.browser.site.facebook"),
  };
  const errors = {
    invalid: t("workspace.browser.shortcut.invalid"), duplicate: t("workspace.browser.shortcut.duplicate"),
    limit: t("workspace.browser.shortcut.limit"), storage: t("workspace.browser.shortcut.storage"),
  };
  return <div className="ws-site-service-rail">
    <nav className="ws-site-scroll" aria-label={t("workspace.browser.sitePicker.shortcuts")} tabIndex={0}>
      {visibleSites.map(site => <div className="ws-site-shortcut" key={site.id}>
        <button type="button" data-shortcut-id={site.id}
          className={sorting.dragging === site.id ? "is-reordering" : undefined}
          title={`${site.name || names[site.id]} · ${t("workspace.browser.shortcut.reorder")}`}
          aria-describedby="ws-shortcut-reorder-hint"
          onPointerDown={event => sorting.pointerDown(event, site.id)} onKeyDown={event => sorting.keyDown(event, site.id)}
          onContextMenu={event => event.preventDefault()} onDragStart={event => event.preventDefault()}
          aria-label={site.name || names[site.id]} disabled={!ready || busy}
          aria-current={activeUrl?.startsWith(site.url) ? "page" : undefined}
          onClick={() => { if (sorting.shouldOpen()) onOpen(site.url); }}>
          <span style={{ backgroundColor: site.color }} aria-hidden="true"><WebsiteMark site={site} /></span>
        </button>
        <button type="button" className="ws-site-remove" aria-label={t("workspace.browser.shortcut.remove", { name: site.name || names[site.id] || site.domain })}
          title={t("workspace.browser.shortcut.remove", { name: site.name || names[site.id] || site.domain })}
          disabled={!ready || busy} onPointerDown={event => event.stopPropagation()}
          onClick={() => { const result = remove(site.id); setError(result ? errors[result] : ""); setAnnouncement(result ? errors[result] : t("workspace.browser.shortcut.remove", { name: site.name || names[site.id] || site.domain })); }}>
          ×
        </button>
      </div>)}
    </nav>
    <span id="ws-shortcut-reorder-hint" className="ws-visually-hidden">{t("workspace.browser.shortcut.reorder")}</span>
    <span className="ws-visually-hidden" role="status">{announcement}</span>
    <button ref={trigger} type="button" className="ws-site-add-shortcut" aria-label={t("workspace.browser.shortcut.add")}
      aria-haspopup="dialog" aria-expanded={open} title={t("workspace.browser.shortcut.add")}
      onClick={() => { setError(""); setOpen(true); }}><AddIcon size={21} aria-hidden="true" /></button>
    {open && <dialog ref={dialog} className="ws-shortcut-dialog" aria-labelledby="ws-shortcut-title"
      onCancel={() => setOpen(false)} onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}>
      <header className="ws-management-heading"><strong id="ws-shortcut-title">{t("workspace.browser.shortcut.add")}</strong>
        <button type="button" aria-label={t("workspace.close")} onClick={() => setOpen(false)}>×</button></header>
      <form onSubmit={event => {
        event.preventDefault();
        const result = add(name, url);
        setError(result ? errors[result] : "");
        if (!result) { setName(""); setUrl(""); }
      }}>
        <label>{t("workspace.browser.shortcut.name")}<input autoFocus value={name} maxLength={40} required
          onChange={event => setName(event.target.value)} autoComplete="off" /></label>
        <label>{t("workspace.browser.shortcut.url")}<input value={url} maxLength={2048} required
          onChange={event => setUrl(event.target.value)} placeholder="https://" autoCapitalize="off" autoComplete="url" spellCheck={false} /></label>
        <p className="ws-muted">{t("workspace.browser.shortcut.hint")}</p>
        {error && <p role="alert" className="ws-error">{error}</p>}
        <button className="ws-primary" type="submit">{t("workspace.browser.shortcut.save")}</button>
      </form>
      {custom.length > 0 && <section className="ws-shortcut-saved" aria-label={t("workspace.browser.shortcut.saved")}>
        <h3>{t("workspace.browser.shortcut.saved")} · {custom.length}</h3>
        <ul>{custom.map(site => <li key={site.id}><span><strong>{site.name}</strong><small>{site.domain}</small></span>
          <button type="button" aria-label={t("workspace.browser.shortcut.remove", { name: site.name || site.domain })}
            onClick={() => { const result = remove(site.id); setError(result ? errors[result] : ""); }}>×</button></li>)}</ul>
      </section>}
    </dialog>}
  </div>;
}
