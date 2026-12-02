import { useEffect, useRef } from "react";
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";

export type BrowserBinding = { profileId: string; viewId: string; session: string };
export type BrowserEnvironment = {
  url: string; title: string; platform: string; login: string; evidence: string; measuredAt: number;
  userAgent: string; browserVersion: string; os: string; languages: string[]; timezone: string; localTime: string;
  screen: { width: number; height: number; dpr: number }; hardwareConcurrency: number; deviceMemory: number | null; online: boolean;
};
export type BrowserNetwork = { ip: string; country?: string; region?: string; city?: string; timezone?: string; organization?: string; source: string; measuredAt: number };
export type BrowserServices = { status: string; measuredAt: number; connections: { key: string; status: string; mode: string; url: string; latencyMs?: number; error?: string; checkedAt: number }[] };
type Sample<T> = { data?: T; error?: string; loading: boolean };
export type Measurements = { key: string; session: string; environment: Sample<BrowserEnvironment>; network: Sample<BrowserNetwork>; services: Sample<BrowserServices> };
type Store = { byProfile: Record<string, Measurements>; revision: number; refresh: () => void };
export const useBrowserMeasurements = create<Store>(set => ({ byProfile: {}, revision: 0, refresh: () => set(s => ({ revision: s.revision + 1 })) }));
const empty = (): Measurements => ({ key: "", session: "", environment: { loading: false }, network: { loading: false }, services: { loading: false } });

/** One producer per active native pane. All consumers share samples; slow
 * probes never own the browser's navigation/keystroke command queue. */
export function useMeasureBrowser(binding: BrowserBinding | null, targetId: string | undefined, url: string | undefined, enabled: boolean) {
  const revision = useBrowserMeasurements(s => s.revision);
  const lastRevision = useRef(revision);
  const session = binding ? `${binding.viewId}:${binding.session}` : "";
  const key = JSON.stringify([session, targetId, url]);
  useEffect(() => {
    if (!binding || !targetId || !url || !enabled) return;
    let cancelled = false;
    const forced = lastRevision.current !== revision;
    lastRevision.current = revision;
    const previous = useBrowserMeasurements.getState().byProfile[binding.profileId];
    useBrowserMeasurements.setState(s => ({ byProfile: { ...s.byProfile, [binding.profileId]: {
      ...empty(), key, session,
      environment: previous?.key === key ? previous.environment : { loading: true },
      network: previous?.session === session ? previous.network : { loading: true },
      services: previous?.session === session ? previous.services : { loading: true },
    } } }));
    const timers: ReturnType<typeof setTimeout>[] = [];
    const update = (name: "environment" | "network" | "services", value: Sample<any>) => {
      if (cancelled) return;
      useBrowserMeasurements.setState(s => {
        const current = s.byProfile[binding.profileId];
        return current?.key === key ? { byProfile: { ...s.byProfile, [binding.profileId]: { ...current, [name]: value } } } : {};
      });
    };
    const probe = async (name: "environment" | "network" | "services", interval: number) => {
      if (cancelled) return;
      if (document.visibilityState === "visible") {
        const before = useBrowserMeasurements.getState().byProfile[binding.profileId]?.[name];
        update(name, { ...before, loading: true });
        try {
          const data = await invoke<any>("workspace_native_tools", { binding, action: name, value: JSON.stringify({ targetId, url }) });
          if (name === "environment" && (!data || !Array.isArray(data.languages) || !data.screen || data.url !== url)) throw new Error("Invalid environment sample");
          if (name === "network" && (!data?.ip || !data?.source)) throw new Error("Invalid network sample");
          if (name === "services" && !Array.isArray(data?.connections)) throw new Error("Invalid service sample");
          update(name, { data, loading: false });
        } catch (error) { update(name, { error: String(error), loading: false }); }
      }
      if (!cancelled) timers.push(setTimeout(() => void probe(name, interval), interval));
    };
    void probe("environment", 12000);
    for (const [name, interval] of [["network", 60000], ["services", 30000]] as const) {
      const cached = previous?.session === session ? previous[name].data : undefined;
      const delay = !forced && cached ? Math.max(0, interval - (Date.now() - cached.measuredAt)) : 0;
      if (delay) timers.push(setTimeout(() => void probe(name, interval), delay));
      else void probe(name, interval);
    }
    return () => { cancelled = true; timers.forEach(clearTimeout); };
  }, [binding?.profileId, session, targetId, url, enabled, revision, key]);
}

export async function loginWebsiteAccount(profileId: string, accountId: string, url: string): Promise<string> {
  const state = await invoke<{ activeId: string | null; sources: (BrowserBinding & { ready: boolean })[] }>("workspace_native_state");
  const source = state.sources.find(s => s.profileId === profileId && s.ready);
  if (!source || state.activeId !== profileId) throw new Error("Selected browser is not ready");
  const binding = { profileId, viewId: source.viewId, session: source.session };
  await invoke("workspace_native_action", { binding, action: "navigate", url });
  for (let attempt = 0; attempt < 14; attempt++) {
    const result = await invoke<{ status: string }>("workspace_native_tools", { binding, action: "accountLogin", value: accountId });
    if (!["noLoginForm", "originMismatch"].includes(result.status) || attempt === 13) return result.status;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return "noLoginForm";
}
