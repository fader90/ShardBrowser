import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { InlineEditor } from "../../features/manage-profiles";
import { fromStored, profileGet, useProfile, type ProfileForm } from "../../entities/profile";
import { proxyLastTest, type ProxyTestSnapshot } from "../../entities/proxy";
import { useStoreChanged } from "../../shared/hooks/useStoreChanged";
import { useNav } from "../../shared/model/navigation";
import { useT } from "../../shared/i18n";
import { AddIcon, GlobeIcon } from "../../shared/icons";
import { fmtUptime } from "../../shared/lib/utils";
import { confirmModal } from "../../shared/lib/confirm";
import { createRequestGate, defaultWorkspaceLayout } from "./model";
import { useWorkspace } from "./state";
import { BrowserInformation } from "./BrowserInformation";
import { NativeBrowserPane } from "./NativeBrowserPane";
import { AccountSwitcher } from "./AccountSwitcher";
import { totalUnread } from "./unread";
import { ProfileIcon } from "../../shared/ui/ProfileIcon";
import { WebsiteShortcuts } from "./WebsiteShortcuts";
import { useShortcutReorder } from "./useShortcutReorder";
import { useAccountOrder } from "./useAccountOrder";
import { CSSelect } from "../../shared/ui/CSSelect";
import { toast } from "../../shared/lib/toast";
import { ThemeSwitch } from "../../features/ThemeSwitch";
import packageInfo from "../../../package.json";
import { Sidebar } from "../../widgets/Sidebar/Sidebar";
import "./workspace.css";

type WorkspaceInfo = {
  config_root: string;
  data_root: string;
  runtime_root: string;
  api_port: number;
  view_transport: string;
  single_window?: { available: boolean; transport: string; engine_version: string; engine_build: string; reason: string };
};

function WorkspaceUptime({ since, foreground }: { since: number; foreground: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!foreground) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since, foreground]);
  return <small>{fmtUptime(Math.max(0, now - since))}</small>;
}

export function WorkspacePage({ foreground = true }: { foreground?: boolean }) {
  const t = useT();
  const setSection = useNav((s) => s.setSection);
  const store = useProfile();
  const [accountSearch, setAccountSearch] = useState("");
  const [accountFolder, setAccountFolder] = useState("all");
  const [accountStatus, setAccountStatus] = useState<"all" | "running" | "idle">("all");
  const { layout, focused: focus, activeId, setActiveId, setFocused: setFocus, updateLayout, resetLayout } = useWorkspace();
  const [config, setConfig] = useState<ProfileForm | null>(null);
  const [configError, setConfigError] = useState("");
  const [proxyTest, setProxyTest] = useState<ProxyTestSnapshot | null>(null);
  const [info, setInfo] = useState<WorkspaceInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const gate = useRef(createRequestGate());
  const configCache = useRef(new Map<string, ProfileForm>());
  const configCacheVersion = useRef(new Map<string, number>());
  const detailReload = useRef(0);
  const [detailVersion, setDetailVersion] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [serviceRailHost, setServiceRailHost] = useState<HTMLDivElement | null>(null);
  const shortcutPending = useRef(false);
  const [shortcutBusy, setShortcutBusy] = useState(false);
  const layoutMenu = useRef<HTMLDetailsElement>(null);
  const editor = useRef<HTMLDialogElement>(null);
  const editorTrigger = useRef<HTMLElement | null>(null);
  const confirmingClose = useRef(false);
  const active = store.profiles.find((p) => p.id === activeId) ?? null;
  const proxy = store.proxies.find((p) => p.id === active?.proxy_id);
  const template = store.fingerprints.find((p) => p.id === config?.gpu_preset_id);
  const visibleLayout = { ...layout, accounts: layout.accounts && layout.navigation };
  const panels = focus
    ? { ...visibleLayout, inspector: false, header: false, footer: false }
    : visibleLayout;
  const runningCount = Object.keys(store.running).length;
  const unread = totalUnread(store.profiles, store.running, store.unreadCounts);
  const accounts = useAccountOrder(store.profiles, store.status === "ready");
  const folders = useMemo(() => [...new Set([...store.folderRegistry, ...store.profiles.map(p => p.folder).filter(Boolean)])].sort(), [store.profiles, store.folderRegistry]);
  const matchingAccounts = useMemo(() => {
    const query = accountSearch.trim().toLocaleLowerCase();
    return accounts.profiles.filter(profile =>
      (accountFolder === "all" || `folder:${profile.folder || ""}` === accountFolder)
      && (!query || [profile.name, profile.notes || "", ...profile.tags].some(value => value.toLocaleLowerCase().includes(query))),
    );
  }, [accounts.profiles, accountSearch, accountFolder]);
  const matchingRunning = matchingAccounts.filter(profile => !!store.running[profile.id]).length;
  const ordered = matchingAccounts.filter(profile => accountStatus === "all" || (accountStatus === "running") === !!store.running[profile.id]);
  const accountSorting = useShortcutReorder(ordered.map(profile => profile.id), accounts.reorder,
    !foreground || !panels.accounts || drawerOpen || layoutOpen || switchOpen, {
      containerSelector: ".ws-account-list", itemAttribute: "data-account-order-id",
      canMove: (from, to) => ordered.find(profile => profile.id === from)?.pinned === ordered.find(profile => profile.id === to)?.pinned,
    });
  const displayedAccounts = accountSorting.preview
    ? [...ordered].sort((a, b) => accountSorting.preview!.indexOf(a.id) - accountSorting.preview!.indexOf(b.id))
    : ordered;
  const filtersActive = Boolean(accountSearch || accountFolder !== "all" || accountStatus !== "all");
  const resetAccountFilters = () => { setAccountSearch(""); setAccountFolder("all"); setAccountStatus("all"); };
  const regions = [
    { key: "navigation", label: t("workspace.region.navigation") },
    { key: "inspector", label: t("workspace.region.inspector") },
    { key: "header", label: t("workspace.region.header") },
    { key: "footer", label: t("workspace.region.footer") },
  ] as const;

  useEffect(() => { void store.init(); }, [store.init]);
  useEffect(() => {
    if (accountFolder !== "all" && accountFolder !== "folder:" && !folders.some(folder => `folder:${folder}` === accountFolder)) setAccountFolder("all");
  }, [accountFolder, folders]);
  useEffect(() => {
    if (foreground) return store.startProcessPolling();
  }, [foreground, store.startProcessPolling]);
  useStoreChanged(() => { void store.reload(); setDetailVersion(++detailReload.current); });
  useEffect(() => {
    if (!store.profiles.some((p) => p.id === activeId)) setActiveId(store.profiles[0]?.id ?? null);
  }, [store.profiles, activeId]);
  useEffect(() => {
    let cancelled = false;
    invoke<WorkspaceInfo>("workspace_info").then((value) => { if (!cancelled) setInfo(value); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    const request = gate.current.begin();
    const cached = activeId ? configCache.current.get(activeId) : undefined;
    setConfig(cached ?? null);
    setConfigError("");
    if (activeId && cached && configCacheVersion.current.get(activeId) === detailVersion) {
      return () => gate.current.cancel();
    }
    if (activeId) {
      profileGet(activeId).then((value) => {
        if (gate.current.current(request)) {
          const next = fromStored(value);
          configCache.current.set(activeId, next);
          configCacheVersion.current.set(activeId, detailVersion);
          setConfig(next);
        }
      }).catch((error) => {
        if (gate.current.current(request)) setConfigError(String(error));
      });

    }
    return () => gate.current.cancel();
  }, [activeId, active?.proxy_id, store.profiles, detailVersion]);
  useEffect(() => {
    let cancelled = false;
    setProxyTest(null);
    if (active?.proxy_id) proxyLastTest(active.proxy_id).then(value => { if (!cancelled) setProxyTest(value); }).catch(() => {});
    return () => { cancelled = true; };
  }, [active?.proxy_id, detailVersion]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (foreground && event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !drawerOpen && !switchOpen && !document.querySelector("dialog[open]")) setFocus(false);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [drawerOpen, switchOpen, foreground]);
  useEffect(() => {
    if (!foreground || !drawerOpen || !editor.current) return;
    const dialog = editor.current;
    dialog.showModal();
    return () => {
      dialog.close();
      editorTrigger.current?.focus();
    };
  }, [drawerOpen, foreground]);
  useEffect(() => {
    if (layoutMenu.current) layoutMenu.current.open = false;
    setLayoutOpen(false);
    setSwitchOpen(false);
  }, [foreground, focus]);
  useEffect(() => {
    if (!layoutOpen) return;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (layoutMenu.current && !layoutMenu.current.contains(event.target as Node)) layoutMenu.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [layoutOpen]);
  useEffect(() => {
    if (drawerOpen && !store.expanded) setDrawerOpen(false);
  }, [drawerOpen, store.expanded]);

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
  const singleWindowReady = info?.single_window?.available === true;
  const running = active ? store.running[active.id] : undefined;
  const nativeVisible = singleWindowReady && Boolean(running);
  const accountToggleLabel = panels.accounts ? t("workspace.hideAccounts") : t("workspace.showAccounts");
  const openWorkspaceWebsite = async (url?: string) => {
    if (!active || shortcutPending.current || store.startBusy.has(active.id)) return;
    shortcutPending.current = true;
    setShortcutBusy(true);
    try {
      if (!store.running[active.id] && !await store.startSingleWindow(active)) return;
      if (!url) return;
      for (let attempt = 0; attempt < 40; attempt++) {
        const state = await invoke<{ sources: { profileId: string; viewId: string; session: string; ready: boolean; targetId?: string }[] }>("workspace_native_state");
        const source = state.sources.find(item => item.profileId === active.id && item.ready);
        if (source) {
          await invoke("workspace_native_action", {
            binding: { profileId: source.profileId, viewId: source.viewId, session: source.session },
            action: "navigate", targetId: source.targetId, url,
          });
          return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 250));
      }
      toast.err(t("workspace.browser.launchTimeout"));
    } catch (cause) {
      toast.err(String(cause));
    } finally {
      shortcutPending.current = false;
      setShortcutBusy(false);
    }
  };
  const layoutControl = (
    <details className="ws-layout-control" ref={layoutMenu} onToggle={event => {
              setLayoutOpen(event.currentTarget.open);
              if (event.currentTarget.open) setSwitchOpen(false);
            }}
            onKeyDown={event => {
              if (event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); event.stopPropagation(); }
            }}><summary aria-label={t("workspace.layout")} title={t("workspace.layout")}>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M8 3v18M8 15h13" /></svg>
            </summary><div className="ws-layout-menu">
            {regions.map(({ key, label }) => <label key={key}><input type="checkbox" checked={panels[key]} onChange={(event) => {
              const checked = event.target.checked;
              updateLayout({
                ...(focus ? { inspector: false, header: false, footer: false } : {}),
                ...(key === "navigation" ? { navigation: checked, accounts: checked } : { [key]: checked }),
              });
              setFocus(false);
            }} />{label}</label>)}
            <button onClick={resetLayout}>{t("workspace.restore")}</button>
          </div></details>
  );
  return (
    <section hidden={!foreground} className={`ws-root${focus ? " ws-focused" : ""}${nativeVisible ? " ws-has-native" : ""}`} aria-label={t("workspace.title")}
      style={{ "--ws-accounts": `${layout.accountWidth}px`, "--ws-inspector": `${layout.inspectorWidth}px` } as CSSProperties}>
      <div className="ws-body">
        <div className="ws-workspace-rail">
          <button type="button" className="ws-account-toggle ws-home-toggle" aria-controls="ws-account-panel"
            aria-expanded={panels.accounts} aria-label={accountToggleLabel}
            title={`${accountToggleLabel} · ${panels.accounts ? t("workspace.focus") : t("workspace.exitFocus")}`}
            onClick={() => { updateLayout({ accounts: !panels.accounts, ...(!panels.accounts ? { navigation: true } : {}) }); setFocus(panels.accounts); }}>
            <svg viewBox="0 0 24 24" width="23" height="23" fill="none" aria-hidden="true">
              <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
            </svg>
            {unread > 0 && <span className="ws-unread-badge" role="status"
              aria-label={t("workspace.unreadCount", { n: unread })}>{unread > 99 ? "99+" : unread}</span>}
          </button>
          <div ref={setServiceRailHost} className="ws-service-rail-slot">
            {!nativeVisible && <WebsiteShortcuts ready={singleWindowReady && Boolean(active)} busy={shortcutBusy || Boolean(active && store.startBusy.has(active.id))}
              activeUrl={undefined} onOpen={url => { void openWorkspaceWebsite(url); }} />}
          </div>
          <div className="ws-rail-controls">
          {!panels.footer && <button type="button" className="ws-footer-restore" aria-label={t("workspace.showFooter")} title={t("workspace.showFooter")}
            onClick={() => { updateLayout({ footer: true }); setFocus(false); }}>
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M3 15h18m-12 3h6" /></svg>
          </button>}
          {layoutControl}
          {foreground && <Sidebar integrated appearance={false} iconOnly />}
          </div>
        </div>
        <div className="ws-stage">
          <div className="ws-stage-body">
        {panels.accounts && <aside id="ws-account-panel" className="ws-accounts" aria-label={t("workspace.accounts")}>
          <div className="ws-account-search">
            <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" stroke="currentColor" strokeWidth="1.6" /><path d="m13 13 4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
            <input aria-label={t("workspace.search")} value={accountSearch} onChange={(event) => setAccountSearch(event.target.value)} placeholder={t("workspace.searchHint")} />
            {accountSearch && <button type="button" aria-label={t("workspace.clearSearch")} onClick={() => setAccountSearch("")}>×</button>}
          </div>
          <div className="ws-account-status" role="group" aria-label={t("workspace.process")}>
            {([
              ["all", t("workspace.all"), matchingAccounts.length],
              ["running", t("workspace.running"), matchingRunning],
              ["idle", t("workspace.stopped"), matchingAccounts.length - matchingRunning],
            ] as const).map(([value, label, count]) => <button key={value} type="button" aria-pressed={accountStatus === value}
              onClick={() => setAccountStatus(value)}>{label}<span>{count}</span></button>)}
          </div>
          <div className="ws-account-folder">
            <CSSelect title={t("workspace.folder")} value={accountFolder} onChange={setAccountFolder} options={[
              { value: "all", label: t("workspace.allFolders") },
              { value: "folder:", label: t("workspace.unfiled") },
              ...folders.map(folder => ({ value: `folder:${folder}`, label: folder })),
            ]} />
          </div>
          {filtersActive && <div className="ws-account-results"><span>{t("workspace.resultCount", { n: ordered.length })}</span>
            <button type="button" onClick={resetAccountFilters}>{t("workspace.clearFilters")}</button></div>}
          <div className="ws-account-list">
            {displayedAccounts.map((profile) => <div key={profile.id} data-account-order-id={profile.id} className={`ws-account-row${profile.id === activeId ? " is-active" : ""}${profile.id === accountSorting.dragging ? " is-reordering" : ""}`}>
              <button className="ws-account" aria-pressed={profile.id === activeId} title={t("workspace.reorderAccount")}
                onPointerDown={event => accountSorting.pointerDown(event, profile.id)} onKeyDown={event => accountSorting.keyDown(event, profile.id)}
                onContextMenu={event => event.preventDefault()} onDragStart={event => event.preventDefault()}
                onClick={() => { if (accountSorting.shouldOpen()) switchAccount(profile.id); }}>
              <ProfileIcon color={profile.color} className="ws-avatar" />
              <span className="ws-account-details"><strong>{profile.pinned ? "★ " : ""}{profile.name}</strong><small className="ws-account-meta"><i className={store.running[profile.id] ? "is-running" : ""} aria-hidden="true" />{store.running[profile.id] ? t("workspace.running") : t("workspace.stopped")} · {profile.folder || t("workspace.unfiled")}</small>{profile.tags.length > 0 && <small className="ws-account-tags">{profile.tags.join(" · ")}</small>}{profile.notes?.trim() && <small className="ws-account-note" title={profile.notes}>{profile.notes}</small>}</span>
              {store.running[profile.id] && store.unreadCounts[profile.id] > 0 && <span className="ws-unread-badge" role="status" aria-label={t("workspace.unreadCount", { n: store.unreadCounts[profile.id] })} title={t("workspace.unreadCount", { n: store.unreadCounts[profile.id] })}>{store.unreadCounts[profile.id] > 99 ? "99+" : store.unreadCounts[profile.id]}</span>}
              </button>
              {profile.id === activeId && <div className="ws-account-row-actions">
                <button type="button" disabled={store.startBusy.has(profile.id) || (!store.running[profile.id] && !singleWindowReady)}
                  title={store.running[profile.id] ? t("workspace.stop") : t("workspace.singleWindowLaunch")}
                  aria-label={store.running[profile.id] ? t("workspace.stop") : t("workspace.singleWindowLaunch")}
                  onClick={() => void store.startSingleWindow(profile)}>{store.startBusy.has(profile.id) ? (store.running[profile.id] ? t("workspace.stopping") : t("workspace.starting")) : store.running[profile.id] ? t("workspace.stopShort") : t("workspace.openAccount")}</button>
                <button type="button" onClick={() => openEditor()}>{t("workspace.editShort")}</button>
                <button type="button" aria-pressed={profile.pinned} aria-label={t(profile.pinned ? "workspace.unpin" : "workspace.pin")}
                  title={t(profile.pinned ? "workspace.unpin" : "workspace.pin")} onClick={() => void store.togglePin(profile)}>{profile.pinned ? "★" : "☆"}</button>
              </div>}
            </div>)}
            {ordered.length === 0 && <div className="ws-account-empty"><p className="ws-muted">{store.status === "loading" ? t("workspace.loading") : t("workspace.noMatches")}</p>
              {filtersActive && <button type="button" onClick={resetAccountFilters}>{t("workspace.clearFilters")}</button>}</div>}
          </div>
          <button className="ws-add" onClick={() => void openEditor(true)}>＋ {t("workspace.add")}</button>
        </aside>}
        {panels.accounts && resizeHandle("accountWidth")}
        <div className={`ws-content${nativeVisible ? " ws-native-content" : ""}`} id="workspace-content" tabIndex={-1} data-scroll-region={foreground || undefined}>
          {foreground && <h1 className="ws-visually-hidden">{t("workspace.title")}</h1>}
          {panels.header && <div className="ws-toolbar ws-content-heading">
            <div className="ws-toolbar-copy">
              <h2>{active?.name || t("workspace.welcome")}</h2>
            </div>
            <div className="ws-toolbar-actions">
              {active && <button onClick={() => void openEditor()}>{t("workspace.edit")}</button>}
              {panels.header && <button className="ws-toolbar-primary" onClick={() => void openEditor(true)}>
                <AddIcon className="size-4" />{t("workspace.add")}
              </button>}
            </div>
          </div>}
          {store.error && <div role="alert" className="ws-error">{store.error}<button onClick={() => void store.init()}>{t("workspace.retry")}</button></div>}
          {configError && <div role="alert" className="ws-error">{configError}<button onClick={() => setDetailVersion(++detailReload.current)}>{t("workspace.retry")}</button></div>}
          {!nativeVisible && !singleWindowReady && <div className="ws-engine-note"><GlobeIcon className="size-6" aria-hidden="true" /><div><strong>{t("workspace.nativePending")}</strong><p>{info?.single_window?.reason || t("workspace.nativeDescription")}</p></div></div>}
          {active ? <>
            {panels.header && <div className="ws-actions">
              <button className="ws-primary" disabled={store.startBusy.has(active.id) || (!running && !singleWindowReady)} onClick={() => void store.startSingleWindow(active)}>{store.startBusy.has(active.id) ? (running ? t("workspace.stopping") : t("workspace.starting")) : running ? t("workspace.stop") : singleWindowReady ? t("workspace.singleWindowLaunch") : t("workspace.singleWindowPending")}</button>
              {!running && <button className="ws-fallback" onClick={() => void store.startStop(active)}>{t("workspace.independentLaunch")}</button>}
              <button onClick={() => void store.togglePin(active)}>{active.pinned ? t("workspace.unpin") : t("workspace.pin")}</button>
              <button onClick={() => { store.setFolderModal({ profileId: active.id }); setSection("browsers"); }}>{t("workspace.move")}</button>
            </div>}
            {nativeVisible ? <NativeBrowserPane profileId={active.id} serviceRailHost={serviceRailHost} inspector={panels.inspector} foreground={foreground} suspended={drawerOpen || layoutOpen || switchOpen || !foreground} /> : <>
            <div className="ws-card"><h3>{t("workspace.environment")}</h3><dl className="ws-summary">{summary.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
              {active.notes?.trim() && <div className="ws-profile-note"><strong>{t("workspace.notes")}</strong><p>{active.notes}</p></div>}
              {config && <details><summary>User-Agent</summary><p className="ws-mono">{config.user_agent}</p></details>}
              <p className="ws-muted">{t("workspace.savedOnly")}</p>
            </div>
            <div className="ws-card"><h3>{t("workspace.tools")}</h3><p>{t("workspace.toolsDescription")}</p>
              <div className="ws-tool-grid"><button onClick={() => void openEditor()}>{t("workspace.bindExtensions")}</button><button onClick={() => setSection("extensions")}>{t("sidebar.navExtensions")}</button><button onClick={() => setSection("browsers")}>{t("workspace.backup")}</button><button onClick={() => setSection("settings")}>{t("sidebar.navSettings")}</button></div>
            </div>
            </>}
          </> : <div className="ws-empty"><h3>{t("workspace.empty")}</h3><p>{t("workspace.emptyDescription")}</p><button className="ws-primary" onClick={() => setSection("browsers")}>{t("workspace.import")}</button></div>}
        </div>
        {panels.inspector && resizeHandle("inspectorWidth")}
        {panels.inspector && <aside className="ws-inspector" aria-label={t("workspace.inspector")}>
          <div className="ws-pane-heading"><strong>{t("workspace.inspector")}</strong><button aria-label={t("workspace.hideInspector")} onClick={() => updateLayout({ inspector: false })}>›</button></div>
          <div className="ws-status"><span>{t("workspace.process")}</span><strong>{active && store.running[active.id] ? t("workspace.running") : t("workspace.stopped")}</strong>
            {active && store.running[active.id] && <WorkspaceUptime since={store.running[active.id]} foreground={foreground} />}</div>
          {active && <BrowserInformation key={active.id} profileId={active.id} />}
          {proxyTest && <details className="ws-paths"><summary>{t("workspace.lastProxyTest")}</summary><p>{proxyTest.ip} · {proxyTest.city}</p><small>{proxyTest.last_seen}</small></details>}
          {info && <details className="ws-paths"><summary>{t("workspace.isolation")}</summary><dl>{Object.entries({ CONFIG: info.config_root, DATA: info.data_root, RUNTIME: info.runtime_root, API: `127.0.0.1:${info.api_port}` }).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></details>}
        </aside>}
      </div>
      {panels.footer && <div className="ws-command-bar ws-bottom-bar">
        <div className="ws-dock" aria-label={t("workspace.layout")}>
          <AccountSwitcher profiles={store.profiles} folders={folders} activeId={activeId}
            running={store.running} unreadCounts={store.unreadCounts} disabled={drawerOpen || saving}
            open={switchOpen} onOpenChange={open => {
              if (open && layoutMenu.current) { layoutMenu.current.open = false; setLayoutOpen(false); }
              setSwitchOpen(open);
            }} onSelect={id => { switchAccount(id); resetAccountFilters(); }} />
        </div>
        <footer className="ws-footer"><i className={runningCount > 0 ? "is-running" : ""} aria-hidden="true" /><span>{t("workspace.runningCount", { n: runningCount })}</span></footer>
        <div className="ws-appearance"><ThemeSwitch compact /><span className="app-version">v{packageInfo.version}</span></div>
      </div>}
      </div></div>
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
