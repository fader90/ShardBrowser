import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../shared/i18n";

type NativeSource = { profileId: string; viewId: string; session: string; ready: boolean; targetId: string | null };
type BrowserTab = { id: string; title: string; url: string };
type NativeState = { activeId: string | null; sources: NativeSource[]; tabs: BrowserTab[]; shortcut?: string; shortcutSequence?: number };

export function NativeBrowserPane({ profileId, suspended }: { profileId: string; suspended: boolean }) {
  const t = useT();
  const viewport = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const handledShortcut = useRef(0);
  const [state, setState] = useState<NativeState>({ activeId: null, sources: [], tabs: [] });
  const [url, setUrl] = useState("");
  const [editingAddress, setEditingAddress] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const source = state.sources.find((item) => item.profileId === profileId);
  const binding = useMemo(() => source ? {
    profileId, viewId: source.viewId, session: source.session,
  } : null, [profileId, source?.viewId, source?.session]);
  const currentBinding = useRef(binding);
  currentBinding.current = binding;
  const activeTab = state.tabs.find((tab) => tab.id === source?.targetId);
  const ready = state.activeId === profileId && source?.ready === true;

  const act = useCallback(async (action: string, targetId?: string, value?: string) => {
    if (!binding) return;
    const requestedBinding = binding;
    setBusy(true); setError("");
    try {
      await invoke("workspace_native_action", { binding, action, targetId, url: value });
    } catch (cause) {
      if (currentBinding.current === requestedBinding) setError(String(cause));
    } finally {
      if (currentBinding.current === requestedBinding) setBusy(false);
    }
  }, [binding]);

  useEffect(() => { setBusy(false); setError(""); setEditingAddress(false); }, [binding]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await invoke<NativeState>("workspace_native_state");
        if (!cancelled) { setState(next); timer = setTimeout(poll, 500); }
      } catch (cause) {
        if (!cancelled) { setError(String(cause)); timer = setTimeout(poll, 1500); }
      }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, []);
  useEffect(() => {
    if (source?.ready && state.activeId !== profileId) void act("activateProfile");
  }, [source?.viewId, source?.ready, state.activeId, profileId, act]);
  useEffect(() => {
    if (!editingAddress) setUrl(activeTab?.url === "about:blank" ? "" : activeTab?.url ?? "");
  }, [activeTab?.id, activeTab?.url, editingAddress]);
  useEffect(() => {
    const sequence = state.shortcutSequence ?? 0;
    if (!ready || sequence <= handledShortcut.current) return;
    handledShortcut.current = sequence;
    if (state.shortcut === "address") { address.current?.focus(); address.current?.select(); }
    else if (["newTab", "closeTab", "reload", "back", "forward"].includes(state.shortcut ?? ""))
      void act(state.shortcut!);
  }, [state.shortcutSequence, state.shortcut, ready, act]);
  useEffect(() => {
    const element = viewport.current;
    if (!element || !binding) return;
    let frame = 0, cancelled = false;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (cancelled) return;
        const rect = element.getBoundingClientRect();
        const modal = document.querySelector("dialog[open], [role='dialog'][aria-modal='true']");
        void invoke("workspace_native_bounds", {
          binding,
          x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: rect.width, height: rect.height,
          visible: ready && !suspended && !modal && document.visibilityState === "visible",
        }).catch((cause) => { if (!cancelled) setError(String(cause)); });
      });
    };
    const resize = new ResizeObserver(update);
    const modal = new MutationObserver(update);
    resize.observe(element);
    modal.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open", "aria-modal"], childList: true });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      cancelled = true; cancelAnimationFrame(frame); resize.disconnect(); modal.disconnect();
      window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true);
      document.removeEventListener("visibilitychange", update);
      void invoke("workspace_native_bounds", { binding, x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => {});
    };
  }, [ready, suspended, binding]);

  const navigate = () => {
    const value = url.trim();
    if (!value) return;
    try {
      const parsed = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`);
      if (!["https:", "http:", "about:"].includes(parsed.protocol)) throw new Error(t("workspace.browser.invalidAddress"));
      setEditingAddress(false);
      void act("navigate", source?.targetId ?? undefined, parsed.href);
    } catch { setError(t("workspace.browser.invalidAddress")); }
  };

  return <section className="ws-native-browser" aria-label={t("workspace.browser.title")}>
    <div className="ws-native-tabs" role="tablist" aria-label={t("workspace.browser.tabs")}>
      {state.activeId === profileId && state.tabs.map((tab) => <div className="ws-native-tab" key={tab.id}>
        <button role="tab" aria-selected={tab.id === source?.targetId} disabled={busy}
          onClick={() => void act("activateTab", tab.id)} title={tab.title || tab.url}>
          {tab.title || t("workspace.browser.newTab")}
        </button>
        <button className="ws-native-close" aria-label={t("workspace.browser.closeTab")}
          disabled={busy} onClick={() => void act("closeTab", tab.id)}>×</button>
      </div>)}
      <button aria-label={t("workspace.browser.newTab")} disabled={busy || !ready}
        onClick={() => void act("newTab")}>＋</button>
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
    </form>
    {error && <p role="alert" className="ws-error">{error}</p>}
    <div ref={viewport} className="ws-native-viewport" aria-label={t("workspace.browser.viewport")}>
      {!ready && <p role="status">{t("workspace.browser.connecting")}</p>}
    </div>
  </section>;
}
