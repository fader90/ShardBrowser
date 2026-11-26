import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { InlineEditor } from "../../features/manage-profiles";
import { fromStored, profileGet, useProfile, useVisibleProfiles, type ProfileForm } from "../../entities/profile";
import { proxyLastTest, type ProxyTestSnapshot } from "../../entities/proxy";
import { useStoreChanged } from "../../shared/hooks/useStoreChanged";
import { useNav } from "../../shared/model/navigation";
import { useT } from "../../shared/i18n";
import type { Section } from "../../shared/types";
import { fmtUptime } from "../../shared/lib/utils";
import { confirmModal } from "../../shared/lib/confirm";
import { createRequestGate, defaultWorkspaceLayout, parseWorkspaceLayout, WORKSPACE_LAYOUT_KEY, type WorkspaceLayout } from "./model";
import "./workspace.css";

type WorkspaceInfo = { config_root: string; data_root: string; runtime_root: string; api_port: number; view_transport: string };
const destinations: { id: Section; key: string; icon: string }[] = [
  { id: "browsers", key: "sidebar.navBrowsers", icon: "▦" },
  { id: "proxies", key: "sidebar.navProxies", icon: "⇄" },
  { id: "fingerprints", key: "sidebar.navFingerprints", icon: "◎" },
  { id: "extensions", key: "sidebar.navExtensions", icon: "⊞" },
  { id: "bookmarks", key: "sidebar.navBookmarks", icon: "☆" },
  { id: "trash", key: "sidebar.navTrash", icon: "♲" },
  { id: "patchlog", key: "sidebar.navPatchLog", icon: "↗" },
  { id: "settings", key: "sidebar.navSettings", icon: "⚙" },
];

function loadLayout() {
  try { return parseWorkspaceLayout(JSON.parse(localStorage.getItem(WORKSPACE_LAYOUT_KEY) || "null")); }
  catch { return { ...defaultWorkspaceLayout }; }
}

export function WorkspacePage() {
  const t = useT();
  const setSection = useNav((s) => s.setSection);
  const store = useProfile();
  const visible = useVisibleProfiles();
  const [layout, setLayout] = useState(loadLayout);
  const [focus, setFocus] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [config, setConfig] = useState<ProfileForm | null>(null);
  const [configError, setConfigError] = useState("");
  const [proxyTest, setProxyTest] = useState<ProxyTestSnapshot | null>(null);
  const [info, setInfo] = useState<WorkspaceInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const gate = useRef(createRequestGate());
  const detailReload = useRef(0);
  const [detailVersion, setDetailVersion] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const editor = useRef<HTMLDialogElement>(null);
  const editorTrigger = useRef<HTMLElement | null>(null);
  const confirmingClose = useRef(false);
  const active = store.profiles.find((p) => p.id === activeId) ?? null;
  const proxy = store.proxies.find((p) => p.id === active?.proxy_id);
  const template = store.fingerprints.find((p) => p.id === config?.gpu_preset_id);
  const panels = focus
    ? { ...layout, accounts: false, inspector: false, header: false, footer: false, navigation: false }
    : layout;
  const runningCount = Object.keys(store.running).length;
  const ordered = useMemo(() => [...visible].sort((a, b) => Number(b.pinned) - Number(a.pinned)), [visible]);
  const regions = [
    { key: "navigation", label: t("workspace.region.navigation") },
    { key: "accounts", label: t("workspace.region.accounts") },
    { key: "inspector", label: t("workspace.region.inspector") },
    { key: "header", label: t("workspace.region.header") },
    { key: "footer", label: t("workspace.region.footer") },
  ] as const;

  useEffect(() => { void store.init(); return store.startProcessPolling(); }, [store.init, store.startProcessPolling]);
  useStoreChanged(() => { void store.reload(); setDetailVersion(++detailReload.current); });
  useEffect(() => {
    if (!store.profiles.some((p) => p.id === activeId)) setActiveId(store.profiles[0]?.id ?? null);
  }, [store.profiles, activeId]);
  useEffect(() => {
    try { localStorage.setItem(WORKSPACE_LAYOUT_KEY, JSON.stringify(layout)); } catch { /* preferences remain usable in memory */ }
  }, [layout]);
  useEffect(() => {
    let cancelled = false;
    invoke<WorkspaceInfo>("workspace_info").then((value) => { if (!cancelled) setInfo(value); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    const request = gate.current.begin();
    setConfig(null); setConfigError(""); setProxyTest(null);
    if (activeId) {
      profileGet(activeId).then((value) => {
        if (gate.current.current(request)) setConfig(fromStored(value));
      }).catch((error) => {
        if (gate.current.current(request)) setConfigError(String(error));
      });
      if (active?.proxy_id) {
        proxyLastTest(active.proxy_id).then((value) => {
          if (gate.current.current(request)) setProxyTest(value);
        }).catch(() => {});
      }
    }
    return () => gate.current.cancel();
  }, [activeId, active?.proxy_id, store.profiles, detailVersion]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !drawerOpen) setFocus(false);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [drawerOpen]);
  useEffect(() => {
    if (!drawerOpen || !editor.current) return;
    const dialog = editor.current;
    dialog.showModal();
    return () => {
      dialog.close();
      editorTrigger.current?.focus();
    };
  }, [drawerOpen]);
  useEffect(() => {
    if (drawerOpen && !store.expanded) setDrawerOpen(false);
  }, [drawerOpen, store.expanded]);

  const updateLayout = (patch: Partial<WorkspaceLayout>) => setLayout((value) => parseWorkspaceLayout({ ...value, ...patch }));
  const switchAccount = (id: string) => {
    if (saving || drawerOpen) return;
    setActiveId(id);
  };
  const openEditor = (create = false) => {
    editorTrigger.current = document.activeElement as HTMLElement | null;
    if (create) store.newProfile();
    else if (active && store.expanded !== active.id) void store.expand(active.id);
    if (useProfile.getState().expanded) setDrawerOpen(true);
  };
  const closeEditor = async () => {
    if (saving || confirmingClose.current) return;
    confirmingClose.current = true;
    try {
      if (await confirmModal({ message: t("workspace.discardDraft") }) !== true) return;
      store.cancelEdit(); setDrawerOpen(false);
    } finally { confirmingClose.current = false; }
  };
  const saveEditor = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await store.saveDraft();
      setDetailVersion(++detailReload.current);
    } finally { setSaving(false); }
  };
  const beginResize = (side: "accountWidth" | "inspectorWidth", event: PointerEvent<HTMLButtonElement>) => {
    const element = event.currentTarget;
    element.setPointerCapture(event.pointerId);
    const start = event.clientX; const width = layout[side];
    const move = (next: globalThis.PointerEvent) => updateLayout({ [side]: width + (next.clientX - start) * (side === "accountWidth" ? 1 : -1) });
    const end = () => {
      element.removeEventListener("pointermove", move);
      element.removeEventListener("lostpointercapture", end);
    };
    element.addEventListener("pointermove", move);
    element.addEventListener("lostpointercapture", end);
  };
  const resizeHandle = (side: "accountWidth" | "inspectorWidth") => (
    <button className="ws-resizer" aria-label={side === "accountWidth" ? t("workspace.resizeAccounts") : t("workspace.resizeInspector")}
      onPointerDown={(event) => beginResize(side, event)}
      onDoubleClick={() => updateLayout({ [side]: defaultWorkspaceLayout[side] })}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        updateLayout({ [side]: layout[side] + (event.key === "ArrowRight" ? 16 : -16) * (side === "accountWidth" ? 1 : -1) });
      }} />
  );
  const summary = [
    [t("workspace.proxy"), proxy ? `${proxy.kind}://${proxy.host}:${proxy.port}` : active?.proxy_id ? t("workspace.missingProxy") : t("workspace.direct")],
    [t("workspace.template"), template?.label || config?.gpu_preset_id || "—"],
    [t("workspace.timezone"), config?.timezone || "—"],
    [t("workspace.language"), config?.language || "—"],
    ["WebRTC", config?.webrtc || "—"],
    [t("workspace.cpuMemory"), config ? `${config.hardware_concurrency} / ${config.device_memory} GB` : "—"],
    [t("workspace.screen"), config ? `${config.screen_w || "auto"} × ${config.screen_h || "auto"} · ${config.refresh_rate} Hz` : "—"],
  ];
  return (
    <section className={`ws-root${focus ? " ws-focused" : ""}`} aria-label={t("workspace.title")}
      style={{ "--ws-accounts": `${layout.accountWidth}px`, "--ws-inspector": `${layout.inspectorWidth}px` } as CSSProperties}>
      <a href="#workspace-content" className="ws-skip">{t("workspace.skip")}</a>
      {panels.header && <header className="ws-header">
        <div><span className="ws-eyebrow">{t("workspace.brand")}</span><h1>{t("workspace.title")}</h1></div>
        <span className="ws-badge">{t("workspace.preview")}</span>
        <button onClick={() => void openEditor(true)}>＋ {t("workspace.add")}</button>
      </header>}
      <div className="ws-body">
        {panels.navigation && <nav className="ws-navigation" aria-label={t("workspace.management")}>
          {destinations.map((item) => <button key={item.id} title={t(item.key)} onClick={() => setSection(item.id)}><span aria-hidden="true">{item.icon}</span><small>{t(item.key)}</small></button>)}
        </nav>}
        {panels.accounts && <aside className="ws-accounts" aria-label={t("workspace.accounts")}>
          <div className="ws-pane-heading"><strong>{t("workspace.accounts")} <span>{store.profiles.length}</span></strong><button aria-label={t("workspace.hideAccounts")} onClick={() => updateLayout({ accounts: false })}>‹</button></div>
          <label className="ws-search"><span>{t("workspace.search")}</span><input value={store.search} onChange={(event) => store.setSearch(event.target.value)} placeholder={t("workspace.searchHint")} /></label>
          <label className="ws-filter"><span>{t("workspace.folder")}</span><select value={store.folder} onChange={(event) => store.setFolder(event.target.value)}>
            <option value="all">{t("workspace.all")}</option>
            {[...new Set(store.profiles.map((p) => p.folder).filter(Boolean))].sort().map((folder) => <option key={folder}>{folder}</option>)}
          </select></label>
          <label className="ws-filter"><span>{t("workspace.process")}</span><select value={store.filters.status} onChange={(event) => store.setFilters({ status: event.target.value as "all" | "running" | "idle" })}>
            <option value="all">{t("workspace.all")}</option><option value="running">{t("workspace.running")}</option><option value="idle">{t("workspace.stopped")}</option>
          </select></label>
          <div className="ws-account-list">
            {ordered.map((profile) => <button key={profile.id} className={`ws-account${profile.id === activeId ? " is-active" : ""}`} aria-pressed={profile.id === activeId} onClick={() => switchAccount(profile.id)}>
              <span className="ws-avatar" style={{ borderColor: profile.color || undefined }}>{profile.name.slice(0, 1).toUpperCase()}</span>
              <span><strong>{profile.pinned ? "★ " : ""}{profile.name}</strong><small>{store.running[profile.id] ? t("workspace.running") : t("workspace.stopped")} · {profile.folder || t("workspace.unfiled")}</small>{profile.tags.length > 0 && <small>{profile.tags.join(" · ")}</small>}</span>
            </button>)}
            {ordered.length === 0 && <p className="ws-muted">{store.status === "loading" ? t("workspace.loading") : t("workspace.noMatches")}</p>}
          </div>
          <button className="ws-add" onClick={() => void openEditor(true)}>＋ {t("workspace.add")}</button>
        </aside>}
        {panels.accounts && resizeHandle("accountWidth")}
        <div className="ws-content" id="workspace-content" tabIndex={-1}>
          <div className="ws-content-heading"><div><span className="ws-eyebrow">{t("workspace.current")}</span><h2>{active?.name || t("workspace.welcome")}</h2></div>
            {active && <button onClick={() => void openEditor()}>{t("workspace.edit")}</button>}
          </div>
          {store.error && <div role="alert" className="ws-error">{store.error}<button onClick={() => void store.init()}>{t("workspace.retry")}</button></div>}
          {configError && <div role="alert" className="ws-error">{configError}<button onClick={() => setDetailVersion(++detailReload.current)}>{t("workspace.retry")}</button></div>}
          <div className="ws-engine-note"><span aria-hidden="true">◎</span><div><strong>{t("workspace.nativePending")}</strong><p>{t("workspace.nativeDescription")}</p></div></div>
          {active ? <>
            <div className="ws-actions">
              <button className="ws-primary" disabled={store.startBusy.has(active.id)} onClick={() => void store.startStop(active)}>{store.startBusy.has(active.id) ? t("workspace.starting") : store.running[active.id] ? t("workspace.stop") : t("workspace.launch")}</button>
              <button onClick={() => void store.togglePin(active)}>{active.pinned ? t("workspace.unpin") : t("workspace.pin")}</button>
              <button onClick={() => { store.setFolderModal({ profileId: active.id }); setSection("browsers"); }}>{t("workspace.move")}</button>
            </div>
            <div className="ws-card"><h3>{t("workspace.environment")}</h3><dl className="ws-summary">{summary.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
              {config && <details><summary>User-Agent</summary><p className="ws-mono">{config.user_agent}</p></details>}
              <p className="ws-muted">{t("workspace.savedOnly")}</p>
            </div>
            <div className="ws-card"><h3>{t("workspace.tools")}</h3><p>{t("workspace.toolsDescription")}</p>
              <div className="ws-tool-grid"><button onClick={() => void openEditor()}>{t("workspace.bindExtensions")}</button><button onClick={() => setSection("extensions")}>{t("sidebar.navExtensions")}</button><button onClick={() => setSection("browsers")}>{t("workspace.backup")}</button><button onClick={() => setSection("settings")}>{t("sidebar.navSettings")}</button></div>
            </div>
          </> : <div className="ws-empty"><h3>{t("workspace.empty")}</h3><p>{t("workspace.emptyDescription")}</p><button className="ws-primary" onClick={() => setSection("browsers")}>{t("workspace.import")}</button></div>}
        </div>
        {panels.inspector && resizeHandle("inspectorWidth")}
        {panels.inspector && <aside className="ws-inspector" aria-label={t("workspace.inspector")}>
          <div className="ws-pane-heading"><strong>{t("workspace.inspector")}</strong><button aria-label={t("workspace.hideInspector")} onClick={() => updateLayout({ inspector: false })}>›</button></div>
          <div className="ws-status"><span>{t("workspace.process")}</span><strong>{active && store.running[active.id] ? t("workspace.running") : t("workspace.stopped")}</strong>
            {active && store.running[active.id] && <small>{fmtUptime(Date.now() - store.running[active.id])}</small>}</div>
          <div className="ws-status"><span>{t("workspace.login")}</span><strong>{t("workspace.unknown")}</strong></div>
          <div className="ws-status"><span>{t("workspace.lastProxyTest")}</span><strong>{proxyTest?.ip || t("workspace.notTested")}</strong>{proxyTest && <small>{proxyTest.city} · {proxyTest.last_seen}</small>}</div>
          <div className="ws-card ws-service-note"><h3>{t("workspace.services")}</h3><p>{t("workspace.servicesDescription")}</p><p className="ws-muted">{t("workspace.noRemoteChecks")}</p></div>
          {info && <details className="ws-paths"><summary>{t("workspace.isolation")}</summary><dl>{Object.entries({ CONFIG: info.config_root, DATA: info.data_root, RUNTIME: info.runtime_root, API: `127.0.0.1:${info.api_port}` }).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></details>}
        </aside>}
      </div>
      {panels.footer && <footer className="ws-footer"><span>{t("workspace.runningCount", { n: runningCount })}</span><span>{t("workspace.savedOnly")}</span></footer>}
      <div className="ws-dock" aria-label={t("workspace.layout")}>
        <label><span className="ws-visually-hidden">{t("workspace.switch")}</span><select aria-label={t("workspace.switch")} value={activeId || ""} onChange={(event) => switchAccount(event.target.value)} disabled={drawerOpen}>
          {!activeId && <option value="">{t("workspace.switch")}</option>}
          {store.profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select></label>
        <details><summary>{t("workspace.layout")}</summary><div className="ws-layout-menu">
          {regions.map(({ key, label }) => <label key={key}><input type="checkbox" checked={layout[key]} onChange={(event) => updateLayout({ [key]: event.target.checked })} />{label}</label>)}
          <button onClick={() => { setFocus(false); setLayout({ ...defaultWorkspaceLayout }); }}>{t("workspace.restore")}</button>
        </div></details>
        <button aria-pressed={focus} onClick={() => setFocus((value) => !value)}>{focus ? t("workspace.exitFocus") : t("workspace.focus")}</button>
      </div>
      {drawerOpen && <dialog ref={editor} className="ws-editor" aria-labelledby="workspace-editor-title"
        onKeyDown={(event) => {
          if (event.key === "Escape" && event.nativeEvent.isComposing) {
            event.preventDefault(); event.stopPropagation();
          }
        }}
        onCancel={(event) => { event.preventDefault(); void closeEditor(); }}>
        <header className="ws-pane-heading"><div><h2 id="workspace-editor-title">{t("workspace.edit")}</h2><p>{t("workspace.savedOnly")}</p></div><button disabled={saving} onClick={() => void closeEditor()}>{t("workspace.close")}</button></header>
        <fieldset disabled={saving}>
          {store.draft ? <InlineEditor draft={store.draft} setDraft={store.setDraft} proxies={store.proxies} fingerprints={store.fingerprints} onSave={() => void saveEditor()} onCancel={() => void closeEditor()} /> : <p role="status">{t("workspace.loading")}</p>}
        </fieldset>
        {saving && <p role="status">{t("workspace.saving")}</p>}
      </dialog>}
      <div className="ws-visually-hidden" aria-live="polite">{active?.name}</div>
    </section>
  );
}
