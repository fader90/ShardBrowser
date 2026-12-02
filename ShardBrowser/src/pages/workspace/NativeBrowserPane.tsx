import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useT } from "../../shared/i18n";
import { HOST_OS } from "../../shared/lib/utils";
import { NavBrowsersIcon, NavSettingsIcon, NavExtensionsIcon, MoreIcon, GlobeIcon } from "../../shared/icons";
import { BrowserInformation } from "./BrowserInformation";
import { useMeasureBrowser } from "./browserMeasurements";
import type { AccountSummary } from "../../entities/profile/model/accounts";
import { WebsiteShortcuts, WebsiteMark } from "./WebsiteShortcuts";

import { orderedShortcuts, useWebsiteShortcuts } from "./websiteShortcutsModel";
import { pageLatencyHue, type PageLatency } from "./pageLatency";

type NativeSource = { profileId: string; viewId: string; session: string; ready: boolean; targetId: string | null };
type BrowserTab = { id: string; title: string; url: string };
type BrowserTools = { bookmarked: boolean; zoom: number; extensions: { id: string; name: string; enabled: boolean; optionsUrl?: string; hasAction: boolean }[] };
type DisplayMode = "content" | "full";
const modeKey = (id: string) => `niuniu.browser.display.${id}`;
const GOOGLE_HOME_URL = "https://www.google.com/";
const START_PAGE_URL = "about:blank#niuniu-start";
const isBrandedStartPage = (value: string | undefined) => {
  if (value === START_PAGE_URL) return true;
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "chrome:" && url.hostname === "shardx";
  } catch { return false; }
};
const parseWebsiteAddress = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(/^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return ["http:", "https:"].includes(parsed.protocol) && parsed.hostname ? parsed.href : null;
  } catch { return null; }
};
function loadMode(id: string): DisplayMode {
  try { return localStorage.getItem(modeKey(id)) === "full" ? "full" : "content"; } catch { return "content"; }
}
const browserPages = ["settings", "bookmarks", "extensions", "history", "downloads", "password-manager"] as const;
type NativeState = { activeId: string | null; sources: NativeSource[]; tabs: BrowserTab[]; shortcut?: string; shortcutSequence?: number };
type NativeShortcut = { session: string; shortcut: string; shortcutSequence: number };

export const NativeBrowserPane = memo(function NativeBrowserPane({ profileId, suspended, foreground = true, serviceRailHost, inspector = false }: {
  profileId: string; suspended: boolean; foreground?: boolean; serviceRailHost?: HTMLElement | null; inspector?: boolean;
}) {
  const t = useT();
  const modeLabels = { content: t("workspace.browser.mode.content"), full: t("workspace.browser.mode.full") };
  const customShortcuts = useWebsiteShortcuts(state => state.custom);
  const hiddenShortcuts = useWebsiteShortcuts(state => state.hidden);
  const shortcutOrder = useWebsiteShortcuts(state => state.order);
  const websiteShortcuts = useMemo(() => orderedShortcuts(customShortcuts, shortcutOrder, hiddenShortcuts), [customShortcuts, shortcutOrder, hiddenShortcuts]);
  const siteLabels: Record<string, string> = {
    whatsapp: t("workspace.browser.site.whatsapp"),
    telegram: t("workspace.browser.site.telegram"),
    google: t("workspace.browser.site.google"),
    messenger: t("workspace.browser.site.messenger"),
    instagram: t("workspace.browser.site.instagram"),
    facebook: t("workspace.browser.site.facebook"),
  };
  const browserPageLabels = {
    settings: t("workspace.browser.page.settings"),
    bookmarks: t("workspace.browser.page.bookmarks"),
    extensions: t("workspace.browser.page.extensions"),
    history: t("workspace.browser.page.history"),
    downloads: t("workspace.browser.page.downloads"),
    "password-manager": t("workspace.browser.page.passwordManager"),
  };
  const viewport = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const siteAddressInput = useRef<HTMLInputElement>(null);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<DisplayMode>(() => loadMode(profileId));
  const [toolsOpen, setToolsOpen] = useState(false);
  const [tools, setTools] = useState<BrowserTools | null>(null);
  const [toolsBusy, setToolsBusy] = useState(false);
  const handledShortcut = useRef(0);
  const [state, setState] = useState<NativeState>({ activeId: null, sources: [], tabs: [] });
  const stateKey = useRef("");
  const updateState = useCallback((next: NativeState) => {
    const key = JSON.stringify(next);
    if (stateKey.current === key) return;
    stateKey.current = key;
    setState(next);
  }, []);
  const [url, setUrl] = useState("");
  const [siteAddress, setSiteAddress] = useState("");
  const [editingAddress, setEditingAddress] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [latency, setLatency] = useState<{ key: string; sample: PageLatency } | null>(null);
  const source = state.sources.find((item) => item.profileId === profileId);
  const binding = useMemo(() => source ? {
    profileId, viewId: source.viewId, session: source.session,
  } : null, [profileId, source?.viewId, source?.session]);
  const currentBinding = useRef(binding);
  currentBinding.current = binding;
  const activeTab = state.activeId === profileId ? state.tabs.find((tab) => tab.id === source?.targetId) : undefined;
  const ready = state.activeId === profileId && source?.ready === true;
  const showSitePicker = ready && isBrandedStartPage(activeTab?.url);
  useMeasureBrowser(binding, activeTab?.id, activeTab?.url, ready && foreground && (inspector || showSitePicker));
  const latencyKey = JSON.stringify([binding, activeTab?.id, activeTab?.url]);
  const websiteOpen = /^https?:\/\//.test(activeTab?.url ?? "");
  const latencySample = foreground && ready && latency?.key === latencyKey ? latency.sample : null;
  const latencyHue = pageLatencyHue(latencySample);

  useEffect(() => {
    if (!binding || !ready || !foreground || suspended || !websiteOpen || !activeTab) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const measure = async () => {
      if (document.visibilityState === "visible") {
        try {
          const sample = await invoke<PageLatency>("workspace_native_tools", {
            binding, action: "latency", value: JSON.stringify({ targetId: activeTab.id, url: activeTab.url }),
          });
          if (!cancelled && sample.url === activeTab.url) setLatency({ key: latencyKey, sample });
        } catch {
          if (!cancelled) setLatency({ key: latencyKey, sample: { url: activeTab.url, status: "unavailable" } });
        }
      }
      if (!cancelled) timer = setTimeout(measure, 15000);
    };
    void measure();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [binding, ready, foreground, suspended, websiteOpen, activeTab?.id, activeTab?.url, latencyKey]);

  const loginAccount = async (account: AccountSummary) => {
    if (!binding) throw new Error("Browser is not running");
    const requested = binding;
    await invoke("workspace_native_action", { binding: requested, action: "navigate", url: account.url });
    for (let attempt = 0; attempt < 14; attempt++) {
      if (currentBinding.current !== requested) throw new Error("Browser session changed");
      try {
        const result = await invoke<{ status: string }>("workspace_native_tools", { binding: requested, action: "accountLogin", value: account.id });
        if (!["noLoginForm", "originMismatch"].includes(result.status) || attempt === 13) return result.status;
      } catch (e) { if (attempt === 13) throw e; }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return "noLoginForm";
  };

  const act = useCallback(async (action: string, targetId?: string, value?: string) => {
    if (!binding) return;
    const requestedBinding = binding;
    setBusy(true); setError("");
    try {
      await invoke("workspace_native_action", { binding, action, targetId, url: value });
      if (currentBinding.current === requestedBinding) {
        const next = await invoke<NativeState>("workspace_native_state", { cached: true });
        if (currentBinding.current === requestedBinding) updateState(next);
      }
    } catch (cause) {
      if (currentBinding.current === requestedBinding) setError(String(cause));
    } finally {
      if (currentBinding.current === requestedBinding) setBusy(false);
    }
  }, [binding]);

  const changeMode = (next: DisplayMode) => {
    setMode(next);
    try { localStorage.setItem(modeKey(profileId), next); } catch { /* private mode */ }
  };
  const closeTools = () => { setToolsOpen(false); toolsTrigger.current?.focus(); };
  const toolAct = useCallback(async (action: string, value?: string) => {
    if (!binding) return;
    const requestedBinding = binding;
    setToolsBusy(true); setError("");
    try {
      const result = await invoke<BrowserTools>("workspace_native_tools", { binding, action, value });
      if (currentBinding.current === requestedBinding && action !== "extensionAction") setTools(result);
    } catch (cause) {
      if (currentBinding.current === requestedBinding) setError(String(cause));
    } finally {
      if (currentBinding.current === requestedBinding) setToolsBusy(false);
    }
  }, [binding]);
  useEffect(() => { setMode(loadMode(profileId)); setToolsOpen(false); setTools(null); setToolsBusy(false); }, [profileId]);
  useEffect(() => {
    if (!foreground) return;
    if (!ready || !binding) {
      setTools(null);
      setToolsBusy(false);
      return;
    }
    let cancelled = false;
    setToolsBusy(true);
    const load = () => { void invoke<BrowserTools>("workspace_native_tools", { binding, action: "state" }).then(result => {
      if (!cancelled) { setTools(result); setError(""); }
    }).catch(cause => {
      if (!cancelled && toolsOpen) setError(String(cause));
    }).finally(() => { if (!cancelled) setToolsBusy(false); }); };
    // Explicitly opened tools respond immediately; passive account changes
    // coalesce before querying extension/background-page state.
    const timer = toolsOpen ? undefined : setTimeout(load, 300);
    if (toolsOpen) load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [toolsOpen, ready, binding, activeTab?.id, activeTab?.url, foreground]);

  useEffect(() => { setBusy(false); setError(""); setEditingAddress(false); setSiteAddress(""); }, [binding]);

  useEffect(() => {
    if (!foreground || !binding || !ready || suspended) return;
    let cancelled = false;
    const subscription = listen<NativeShortcut>("workspace-native-shortcut", ({ payload }) => {
      if (cancelled || document.visibilityState !== "visible" || payload.session !== binding.session
        || currentBinding.current !== binding || !Number.isSafeInteger(payload.shortcutSequence)) return;
      setState(previous => {
        if (previous.activeId !== profileId || payload.shortcutSequence <= (previous.shortcutSequence ?? 0)) return previous;
        const next = { ...previous, shortcut: payload.shortcut, shortcutSequence: payload.shortcutSequence };
        stateKey.current = JSON.stringify(next);
        return next;
      });
    });
    void subscription.catch(() => {}); // State polling also carries shortcuts.
    return () => { cancelled = true; void subscription.then(unlisten => unlisten()).catch(() => {}); };
  }, [foreground, binding, ready, suspended, profileId]);

  useEffect(() => {
    if (!foreground) return;
    let cancelled = false;
    let polling = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (cancelled || polling || document.visibilityState !== "visible") return;
      polling = true;
      let delay = 1000;
      try {
        const next = await invoke<NativeState>("workspace_native_state");
        if (!cancelled && document.visibilityState === "visible") updateState(next);
      } catch (cause) {
        delay = 1500;
        if (!cancelled && document.visibilityState === "visible") setError(String(cause));
      } finally {
        polling = false;
        if (!cancelled && document.visibilityState === "visible") timer = setTimeout(poll, delay);
      }
    };
    const visibilityChanged = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", visibilityChanged);
    void invoke<NativeState>("workspace_native_state", { cached: true }).then(next => {
      if (!cancelled) updateState(next);
    }).catch(() => {}).finally(() => {
      if (!cancelled) timer = setTimeout(poll, 100);
    });
    return () => { cancelled = true; clearTimeout(timer); document.removeEventListener("visibilitychange", visibilityChanged); };
  }, [profileId, foreground]);
  useEffect(() => {
    // Activate once per selected session, not in response to every poll.
    // An API/notification activation updates the shell asynchronously; the old
    // pane must not fight it by reactivating its previous profile.
    if (foreground && source?.ready) void act("activateProfile");
  }, [source?.viewId, source?.ready, profileId, act, foreground]);
  useEffect(() => {
    if (!editingAddress) setUrl(activeTab?.url === "about:blank" || isBrandedStartPage(activeTab?.url) ? "" : activeTab?.url ?? "");
  }, [activeTab?.id, activeTab?.url, editingAddress]);
  useEffect(() => {
    const sequence = state.shortcutSequence ?? 0;
    if (!foreground || !ready || sequence <= handledShortcut.current) return;
    handledShortcut.current = sequence;
    if (state.shortcut === "address") {
      setMode("full");
      requestAnimationFrame(() => { address.current?.focus(); address.current?.select(); });
    }
    else if (["zoomIn", "zoomOut", "resetZoom", "bookmark"].includes(state.shortcut ?? "")) void toolAct(state.shortcut!);
    else if (["newTab", "closeTab", "reload", "back", "forward"].includes(state.shortcut ?? ""))
      { if (state.shortcut === "newTab") { setMode("full"); void act("newTab", undefined, GOOGLE_HOME_URL); } else void act(state.shortcut!); }
  }, [state.shortcutSequence, state.shortcut, ready, act, toolAct, foreground]);
  const viewportStatus = useRef({ ready, showSitePicker, suspended, foreground, targetId: activeTab?.id });
  viewportStatus.current = { ready, showSitePicker, suspended, foreground, targetId: activeTab?.id };
  const refreshBounds = useRef<(() => void) | null>(null);
  useEffect(() => { refreshBounds.current?.(); }, [ready, showSitePicker, suspended, foreground, activeTab?.id]);
  useEffect(() => {
    const element = viewport.current;
    if (!element || !binding) return;
    let frame = 0, cancelled = false;
    let lastBounds = "";
    let sending = false;
    let covered = false, capturePending = false, previewReady = false;
    let previewTarget: string | undefined;
    let previewEpoch = 0;
    let captureTimer: ReturnType<typeof setTimeout> | undefined;
    type Bounds = { binding: NonNullable<typeof binding>; x: number; y: number; width: number; height: number; visible: boolean };
    let lastGeometry = { x: 0, y: 0, width: 0, height: 0 };
    let pending: Bounds | null = null;
    const flush = async () => {
      if (sending || cancelled) return;
      sending = true;
      try {
        while (pending && !cancelled) {
          const next = pending;
          pending = null;
          await invoke("workspace_native_bounds", next);
        }
      } catch (cause) {
        lastBounds = "";
        if (!cancelled) setError(String(cause));
      } finally { sending = false; }
    };
    const submitBounds = (next: Bounds) => {
      if (next.width >= 64 && next.height >= 64) {
        lastGeometry = { x: next.x, y: next.y, width: next.width, height: next.height };
      }
      const key = JSON.stringify(next);
      if (lastBounds === key) return;
      lastBounds = key;
      pending = next;
      void flush();
    };
    const update = () => {
      cancelAnimationFrame(frame);
      const status = viewportStatus.current;
      if (!status.foreground || !status.ready || status.showSitePicker || document.visibilityState !== "visible") {
        // Occluded WebKit windows pause animation frames. Route changes must
        // still hide the sibling native view immediately.
        previewEpoch++;
        clearTimeout(captureTimer);
        covered = false; capturePending = false; previewReady = false;
        setPreview(null);
        submitBounds({ binding, ...lastGeometry, visible: false });
        return;
      }
      frame = requestAnimationFrame(() => {
        if (cancelled) return;
        const rect = element.getBoundingClientRect();
        const { ready, showSitePicker, suspended, foreground, targetId } = viewportStatus.current;
        const overlay = document.querySelector("dialog[open], [role='dialog'][aria-modal='true'], .ws-layout-control[open]");
        const popupOverlaps = [...document.querySelectorAll("[role='listbox'], [role='menu']")].some(popup => {
          const bounds = popup.getBoundingClientRect();
          return bounds.left < rect.right
            && rect.left < bounds.right
            && bounds.top < rect.bottom
            && rect.top < bounds.bottom;
        });
        const railOverlay = [...document.querySelectorAll(".ws-accounts, .ws-inspector, .ws-browser-tools")].some(element =>
          ["absolute", "fixed"].includes(window.getComputedStyle(element).position));
        const covering = foreground && ready && !showSitePicker && document.visibilityState === "visible"
          && Boolean(suspended || overlay || popupOverlaps || railOverlay);
        if (covering !== covered || targetId !== previewTarget) {
          covered = covering; previewTarget = targetId; previewEpoch++;
          clearTimeout(captureTimer);
          capturePending = false; previewReady = false; setPreview(null);
        }
        // Windows owns a real child HWND: hide it immediately for HTML
        // overlays. A synchronous GPU readback here stalls low-power machines.
        if (covering && !previewReady && HOST_OS !== "Windows") {
          // Capture before hiding; otherwise the HTML dialog reveals a white hole.
          // A cancelled/previous-account capture must never paint over a new page.
          if (!capturePending) {
            capturePending = true;
            const epoch = previewEpoch;
            let settled = false;
            const finish = () => {
              if (cancelled || epoch !== previewEpoch || settled) return;
              settled = true;
              clearTimeout(captureTimer);
              previewReady = true;
              // A slow renderer must not leave its native surface over menus.
              // A successful capture gets one frame to commit before hiding.
              requestAnimationFrame(update);
            };
            captureTimer = setTimeout(finish, 250);
            void invoke<string>("workspace_native_tools", { binding, action: "preview" }).then(async data => {
              if (cancelled || epoch !== previewEpoch || settled
                || typeof data !== "string" || !data.startsWith("data:image/jpeg;base64,")) return;
              const image = new Image();
              image.src = data;
              await image.decode();
              if (!cancelled && epoch === previewEpoch && !settled) setPreview(data);
            }).catch(() => {}).finally(finish);
          }
          return;
        }
        const next = {
          binding,
          x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: rect.width, height: rect.height,
          visible: ready && foreground && !showSitePicker && !covering && document.visibilityState === "visible",
        };
        submitBounds(next);
      });
    };
    refreshBounds.current = update;
    const resize = new ResizeObserver(update);
    const popupSelector = "dialog, [role='dialog'], .ws-layout-control, [role='listbox'], [role='menu']";
    const overlaySelector = `${popupSelector}, .ws-accounts, .ws-inspector, .ws-browser-tools`;
    const hasOverlay = (node: Node) => node instanceof HTMLElement
      && (node.matches(overlaySelector) || Boolean(node.querySelector(overlaySelector)));
    const modal = new MutationObserver(records => {
      // Status labels and badges change frequently. Only mutations that can
      // move the viewport or cover it need layout/style reads on the next frame.
      if (records.some(record => {
        const target = record.target;
        if (!(target instanceof HTMLElement)) return false;
        if (target.contains(element) || target.closest(popupSelector)) return true;
        if (record.type === "attributes") {
          return covered || record.attributeName === "role" || hasOverlay(target);
        }
        return [...record.addedNodes, ...record.removedNodes].some(hasOverlay);
      })) update();
    });
    resize.observe(element);
    modal.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open", "aria-modal", "class", "style", "role", "hidden"], childList: true });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      refreshBounds.current = null;
      clearTimeout(captureTimer);
      cancelled = true; pending = null; cancelAnimationFrame(frame); resize.disconnect(); modal.disconnect();
      window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true);
      document.removeEventListener("visibilitychange", update);
      void invoke("workspace_native_bounds", { binding, x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => {});
    };
  }, [binding]);

  const navigate = () => {
    const value = url.trim();
    if (!value) return;
    try {
      const parsed = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`);
      if (!["https:", "http:", "about:", "chrome:", "chrome-extension:"].includes(parsed.protocol)) throw new Error(t("workspace.browser.invalidAddress"));
      setEditingAddress(false);
      void act("navigate", source?.targetId ?? undefined, parsed.href);
    } catch { setError(t("workspace.browser.invalidAddress")); }
  };

  const openPage = (value: string) => {
    changeMode("full");
    void act("newTab", undefined, value);
  };
  const openWebsite = (value: string) => {
    const destination = parseWebsiteAddress(value);
    if (!destination) { setError(t("workspace.browser.invalidAddress")); return; }
    if (!source?.targetId) return;
    setError("");
    setSiteAddress("");
    const existing = state.tabs.find(tab => tab.url === destination || tab.url.startsWith(destination));
    if (existing) void act("activateTab", existing.id);
    else if (showSitePicker) void act("navigate", source.targetId, destination);
    else void act("newTab", undefined, destination);
  };
  const openHome = () => {
    setToolsOpen(false);
    const existing = state.tabs.find(tab => isBrandedStartPage(tab.url));
    if (existing) void act("activateTab", existing.id);
    else void act("newTab", undefined, START_PAGE_URL);
  };
  const railExtensions = tools?.extensions ?? [];
  const serviceRail = <WebsiteShortcuts ready={ready} busy={busy} activeUrl={activeTab?.url}
    onOpen={openWebsite} />;

  return <section className={`ws-native-browser ws-browser-${mode}`} aria-label={t("workspace.browser.title")}>
    {serviceRailHost && createPortal(serviceRail, serviceRailHost)}
    {websiteOpen && <div className="ws-page-status">
      <span className="ws-page-domain" title={activeTab?.url}>{new URL(activeTab!.url).hostname}</span>
      <output className="ws-page-latency" data-status={latencySample?.status ?? "measuring"}
        data-colored={latencyHue !== null}
        style={latencyHue === null ? undefined : { "--ws-latency-hue": latencyHue } as CSSProperties}
        aria-label={t("workspace.browser.latency")}
        title={t("workspace.browser.latencyHint") + (latencySample?.httpStatus ? ` · HTTP ${latencySample.httpStatus}` : "")}>
        <span aria-hidden="true">◷</span> {t("workspace.browser.latency")} · {latencySample?.status === "ok" && Number.isFinite(latencySample.ms)
          ? `${latencySample.ms} ms`
          : latencySample?.status === "timeout" ? t("workspace.browser.latencyTimeout")
          : latencySample ? t("workspace.browser.latencyUnavailable") : "— ms"}
      </output>
    </div>}
    {mode === "full" && <><div className="ws-native-tabs" role="tablist" aria-label={t("workspace.browser.tabs")}>
      {state.activeId === profileId && state.tabs.map((tab) => <div className="ws-native-tab" key={tab.id}>
        <button role="tab" aria-selected={tab.id === source?.targetId} disabled={busy}
          onClick={() => void act("activateTab", tab.id)} title={tab.title || tab.url}>
          {isBrandedStartPage(tab.url) ? t("workspace.browser.sitePicker.home") : tab.title || t("workspace.browser.newTab")}
        </button>
        <button className="ws-native-close" aria-label={t("workspace.browser.closeTab")}
          disabled={busy} onClick={() => void act("closeTab", tab.id)}>×</button>
      </div>)}
      <button aria-label={t("workspace.browser.newTab")} disabled={busy || !ready}
        onClick={() => void act("newTab", undefined, GOOGLE_HOME_URL)}>＋</button>
    </div>
    <form className="ws-native-address" onSubmit={(event) => { event.preventDefault(); navigate(); }}>
      <button type="button" aria-label={t("workspace.browser.back")} disabled={busy || !ready} onClick={() => void act("back")}>←</button>
      <button type="button" aria-label={t("workspace.browser.forward")} disabled={busy || !ready} onClick={() => void act("forward")}>→</button>
      <button type="button" aria-label={t("workspace.browser.reload")} disabled={busy || !ready} onClick={() => void act("reload")}>↻</button>
      <input ref={address} aria-label={t("workspace.browser.address")} placeholder={t("workspace.browser.address")}
        value={url} onChange={(event) => setUrl(event.target.value)}
        onFocus={() => setEditingAddress(true)} onBlur={() => setEditingAddress(false)}
        spellCheck={false} autoCapitalize="off" autoComplete="off" />
      <button type="submit" disabled={busy || !ready}>{t("workspace.browser.go")}</button>
    </form></>}
    {error && <p role="alert" className="ws-error">{error}</p>}
    <div className="ws-native-body">
      {!serviceRailHost && serviceRail}
      {showSitePicker && <section className="ws-site-picker" aria-label={t("workspace.browser.sitePicker.title")}>
        <div className="ws-site-home">
          <header className="ws-site-home-heading">
            <div>
              <span className="ws-site-kicker">{t("workspace.browser.sitePicker.kicker")}</span>
              <h2>{t("workspace.browser.sitePicker.title")}</h2>
              <p>{t("workspace.browser.sitePicker.description")}</p>
            </div>
            <span className="ws-site-window-badge"><span aria-hidden="true" />{t("workspace.browser.sitePicker.singleWindow")}</span>
          </header>
          <form className="ws-site-search" onSubmit={(event) => { event.preventDefault(); openWebsite(siteAddress); }}>
            <GlobeIcon size={19} aria-hidden="true" />
            <input ref={siteAddressInput} aria-label={t("workspace.browser.sitePicker.address")}
              placeholder={t("workspace.browser.sitePicker.address")} value={siteAddress}
              onChange={(event) => setSiteAddress(event.target.value)} autoCapitalize="off" autoComplete="url" spellCheck={false} />
            <button type="submit" disabled={!ready || busy || !siteAddress.trim()}>{t("workspace.browser.sitePicker.open")}</button>
          </form>
          <div className="ws-site-section-heading">
            <h3>{t("workspace.browser.sitePicker.common")}</h3>
            <span>{websiteShortcuts.length}</span>
          </div>
          <nav className="ws-site-grid" aria-label={t("workspace.browser.sitePicker.shortcuts")}>
            {websiteShortcuts.map(site => <button type="button" key={site.id} className={`ws-site-card ws-site-card-${site.id}`}
              disabled={busy} onClick={() => openWebsite(site.url)}>
              <span className="ws-site-card-mark" style={{ backgroundColor: site.color }} aria-hidden="true"><WebsiteMark site={site} /></span>
              <span className="ws-site-card-copy"><strong>{site.name || siteLabels[site.id]}</strong><small>{site.domain}</small></span>
              <span className="ws-site-card-arrow" aria-hidden="true">↗</span>
            </button>)}
          </nav>
          <p className="ws-site-footnote">{t("workspace.browser.sitePicker.customHint")}</p>
          <BrowserInformation profileId={profileId} overview onLogin={loginAccount} />
        </div>
      </section>}
      <div ref={viewport} className="ws-native-viewport" aria-label={t("workspace.browser.viewport")}>
        {preview && <img className="ws-native-preview" src={preview} alt="" aria-hidden="true" draggable={false} />}
        {!ready && <p role="status">{t("workspace.browser.connecting")}</p>}
      </div>
      {toolsOpen && <aside id="ws-browser-tools" className="ws-browser-tools" aria-label={t("workspace.browser.tools")}
        onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); closeTools(); } }}>
        <div className="ws-browser-tools-heading"><strong>{t("workspace.browser.tools")}</strong>
          <button type="button" onClick={closeTools} aria-label={t("workspace.browser.closeTools")}>×</button></div>
        <fieldset className="ws-browser-modes"><legend>{t("workspace.browser.displayMode")}</legend>
          {(["content", "full"] as const).map(value => <label key={value}>
            <input type="radio" name="browser-display" value={value} checked={mode === value} onChange={() => changeMode(value)} />
            {modeLabels[value]}
          </label>)}
        </fieldset>
        <nav className="ws-browser-links" aria-label={t("workspace.browser.commonTools")}>
          {browserPages.map(page => <button type="button" key={page} disabled={!ready || busy}
            onClick={() => openPage(`chrome://${page}/`)}>{browserPageLabels[page]} <span aria-hidden="true">↗</span></button>)}
        </nav>
        <div className="ws-browser-zoom" aria-label={t("workspace.browser.zoom")}>
          <span>{t("workspace.browser.zoom")}</span>
          <button type="button" disabled={!tools || toolsBusy || tools.zoom <= .25} aria-label={t("workspace.browser.zoomOut")}
            onClick={() => void toolAct("zoom", String(Math.max(.25, Math.round((tools!.zoom - .1) * 100) / 100)))}>−</button>
          <button type="button" disabled={!tools || toolsBusy} aria-label={t("workspace.browser.resetZoom")}
            onClick={() => void toolAct("zoom", "1")}>{tools ? `${Math.round(tools.zoom * 100)}%` : "—"}</button>
          <button type="button" disabled={!tools || toolsBusy || tools.zoom >= 5} aria-label={t("workspace.browser.zoomIn")}
            onClick={() => void toolAct("zoom", String(Math.min(5, Math.round((tools!.zoom + .1) * 100) / 100)))}>＋</button>
        </div>
        <button type="button" className="ws-browser-bookmark" disabled={!tools || toolsBusy}
          aria-pressed={tools?.bookmarked ?? false} onClick={() => void toolAct("bookmark")}>
          {tools?.bookmarked ? "★" : "☆"} {tools?.bookmarked ? t("workspace.browser.removeBookmark") : t("workspace.browser.addBookmark")}
        </button>
        <div className="ws-browser-tools-heading"><strong>{t("workspace.browser.page.extensions")}</strong>
          <button type="button" disabled={toolsBusy || !ready} onClick={() => void toolAct("state")}>{t("workspace.browser.refreshTools")}</button></div>
        {toolsBusy && <p role="status">{t("workspace.browser.loadingTools")}</p>}
        {tools && tools.extensions.length === 0 && <p>{t("workspace.browser.noExtensions")}</p>}
        {tools?.extensions.map(extension => <div className="ws-browser-extension" key={extension.id}>
          <span title={extension.name}>{extension.name}</span>
          <small>{extension.enabled ? t("workspace.browser.enabled") : t("workspace.browser.disabled")}</small>
          <div>
            {extension.hasAction && <button type="button" disabled={!extension.enabled || toolsBusy}
              onClick={() => { changeMode("full"); closeTools(); void toolAct("extensionAction", extension.id); }}>{t("workspace.browser.useExtension")}</button>}
            {extension.optionsUrl && <button type="button" disabled={!extension.enabled || busy}
              onClick={() => openPage(extension.optionsUrl!)}>{t("workspace.browser.extensionOptions")}</button>}
            <button type="button" disabled={!ready || busy}
              onClick={() => openPage(`chrome://extensions/?id=${extension.id}`)}>{t("workspace.browser.manageExtension")}</button>
          </div>
        </div>)}
      </aside>}
      <nav className="ws-browser-rail" aria-label={t("workspace.browser.quickControls")}>
        <button type="button" disabled={!ready || busy} aria-label={t("workspace.browser.sitePicker.home")}
          title={t("workspace.browser.sitePicker.home")} onClick={openHome}><GlobeIcon size={19} aria-hidden="true" /></button>
        <button type="button" aria-label={mode === "full" ? modeLabels.content : modeLabels.full}
          title={mode === "full" ? modeLabels.content : modeLabels.full}
          aria-pressed={mode === "full"} onClick={() => changeMode(mode === "full" ? "content" : "full")}><NavBrowsersIcon size={19} aria-hidden="true" /></button>
        <button ref={toolsTrigger} type="button" aria-label={t("workspace.browser.tools")} title={t("workspace.browser.tools")}
          aria-expanded={toolsOpen} aria-controls="ws-browser-tools" onClick={() => setToolsOpen(open => !open)}><MoreIcon size={19} aria-hidden="true" /></button>
        <button type="button" disabled={!ready || busy} aria-label={t("workspace.browser.page.settings")}
          title={t("workspace.browser.page.settings")} onClick={() => openPage("chrome://settings/")}><NavSettingsIcon size={19} aria-hidden="true" /></button>
        <button type="button" disabled={!ready || busy} aria-label={t("workspace.browser.page.extensions")}
          title={t("workspace.browser.page.extensions")} onClick={() => openPage("chrome://extensions/")}><NavExtensionsIcon size={19} aria-hidden="true" /></button>
        {railExtensions.length > 0 && <div className="ws-browser-extension-shortcuts" role="group" aria-label={t("workspace.browser.extensions")}>
          {railExtensions.map(extension => <button type="button" key={extension.id}
            aria-label={t("workspace.browser.useExtensionNamed", { name: extension.name })}
            title={extension.name} disabled={!extension.enabled || toolsBusy || !ready}
            onClick={() => {
              if (extension.hasAction) void toolAct("extensionAction", extension.id);
              else openPage(extension.optionsUrl || `chrome://extensions/?id=${extension.id}`);
            }}>
            <NavExtensionsIcon size={18} aria-hidden="true" />
            <span className="ws-extension-caption" aria-hidden="true">{extension.name.replace(/^niuniu\s*/i, "").trim() || extension.name}</span>
          </button>)}
        </div>}
      </nav>
    </div>
  </section>;
});
