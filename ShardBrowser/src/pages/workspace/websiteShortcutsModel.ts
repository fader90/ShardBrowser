import { create } from "zustand";

export type WebsiteShortcut = { id: string; url: string; domain: string; mark: string; color: string; name?: string };
export const WEBSITE_SHORTCUT_ORDER_KEY = "niuniu.website-shortcut-order.v1";
export const WEBSITE_SHORTCUTS_KEY = "niuniu.website-shortcuts.v1";
export const WEBSITE_SHORTCUTS_HIDDEN_KEY = "niuniu.website-shortcuts-hidden.v1";
export const websiteShortcuts: WebsiteShortcut[] = [
  { id: "whatsapp", url: "https://web.whatsapp.com/", domain: "web.whatsapp.com", mark: "W", color: "#1fa855" },
  { id: "telegram", url: "https://web.telegram.org/", domain: "web.telegram.org", mark: "T", color: "#249bd7" },
  { id: "google", url: "https://www.google.com/", domain: "google.com", mark: "G", color: "#4285f4" },
  { id: "messenger", url: "https://www.messenger.com/", domain: "messenger.com", mark: "M", color: "#0078ff" },
  { id: "instagram", url: "https://www.instagram.com/", domain: "instagram.com", mark: "I", color: "#c13584" },
  { id: "facebook", url: "https://www.facebook.com/", domain: "facebook.com", mark: "f", color: "#1877f2" },
];

export function normalizeShortcutUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return ["https:", "http:"].includes(url.protocol) && url.hostname && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function parseCustomShortcuts(value: unknown): WebsiteShortcut[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set(websiteShortcuts.map(site => site.url));
  return value.slice(0, 200).flatMap(item => {
    if (!item || typeof item !== "object" || typeof item.url !== "string" || typeof item.name !== "string") return [];
    const url = normalizeShortcutUrl(item.url), name = item.name.trim().slice(0, 40);
    if (!url || !name || seen.has(url)) return [];
    seen.add(url);
    const domain = new URL(url).hostname;
    return [{ id: `custom:${url}`, url, name, domain, mark: [...name][0].toLocaleUpperCase(), color: "#5275a3" }];
  });
}
export function parseHiddenShortcuts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const builtInIds = new Set(websiteShortcuts.map(site => site.id));
  return [...new Set(value.filter((id): id is string => typeof id === "string" && builtInIds.has(id)))];
}
function loadHiddenShortcuts(): string[] {
  try { return parseHiddenShortcuts(JSON.parse(localStorage.getItem(WEBSITE_SHORTCUTS_HIDDEN_KEY) || "[]")); }
  catch { return []; }
}
export function orderedShortcuts(custom: WebsiteShortcut[], order: string[], hidden: string[] = []): WebsiteShortcut[] {
  const hiddenIds = new Set(hidden);
  const sites = [...websiteShortcuts.filter(site => !hiddenIds.has(site.id)), ...custom];
  const byId = new Map(sites.map(site => [site.id, site]));
  const result: WebsiteShortcut[] = [];
  for (const id of order) { const site = byId.get(id); if (site) { result.push(site); byId.delete(id); } }
  return [...result, ...byId.values()];
}
function parseOrder(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && id.length <= 2060))].slice(0, 206) : [];
}
function loadOrder(): string[] {
  try { return parseOrder(JSON.parse(localStorage.getItem(WEBSITE_SHORTCUT_ORDER_KEY) || "[]")); }
  catch { return []; }
}
function loadShortcuts() {
  try { return parseCustomShortcuts(JSON.parse(localStorage.getItem(WEBSITE_SHORTCUTS_KEY) || "[]")); }
  catch { return []; }
}
type ShortcutError = "invalid" | "duplicate" | "limit" | "storage";
type ShortcutsState = {
  custom: WebsiteShortcut[];
  hidden: string[];
  order: string[];
  reorder: (ids: string[]) => ShortcutError | null;
  add: (name: string, url: string) => ShortcutError | null;
  remove: (id: string) => ShortcutError | null;
};
export const useWebsiteShortcuts = create<ShortcutsState>((set, get) => {
  const persist = (custom: WebsiteShortcut[]): ShortcutError | null => {
    try { localStorage.setItem(WEBSITE_SHORTCUTS_KEY, JSON.stringify(custom)); }
    catch { return "storage"; }
    set({ custom });
    return null;
  };
  return {
    custom: loadShortcuts(),
    hidden: loadHiddenShortcuts(),
    order: loadOrder(),
    reorder: ids => {
      const { custom, hidden } = get();
      const order = orderedShortcuts(custom, parseOrder(ids), hidden).map(site => site.id);
      try { localStorage.setItem(WEBSITE_SHORTCUT_ORDER_KEY, JSON.stringify(order)); }
      catch { return "storage"; }
      set({ order });
      return null;
    },
    add: (label, address) => {
      const url = normalizeShortcutUrl(address), name = label.trim();
      if (!url || !name || name.length > 40) return "invalid";
      if ([...websiteShortcuts, ...get().custom].some(site => site.url === url)) return "duplicate";
      if (get().custom.length >= 200) return "limit";
      return persist([...get().custom, ...parseCustomShortcuts([{ name, url }])]);
    },
    remove: id => {
      if (get().custom.some(site => site.id === id)) return persist(get().custom.filter(site => site.id !== id));
      if (!websiteShortcuts.some(site => site.id === id)) return null;
      const hidden = [...new Set([...get().hidden, id])];
      try { localStorage.setItem(WEBSITE_SHORTCUTS_HIDDEN_KEY, JSON.stringify(hidden)); }
      catch { return "storage"; }
      set({ hidden });
      return null;
    },
  };
});
// Changes made by another launcher WebView are reflected without reloading profiles.
if (typeof window !== "undefined") window.addEventListener("storage", event => {
  if (event.key === WEBSITE_SHORTCUT_ORDER_KEY) {
    try { useWebsiteShortcuts.setState({ order: parseOrder(JSON.parse(event.newValue || "[]")) }); }
    catch { useWebsiteShortcuts.setState({ order: [] }); }
    return;
  }
  if (event.key === WEBSITE_SHORTCUTS_HIDDEN_KEY) {
    try { useWebsiteShortcuts.setState({ hidden: parseHiddenShortcuts(JSON.parse(event.newValue || "[]")) }); }
    catch { useWebsiteShortcuts.setState({ hidden: [] }); }
    return;
  }
  if (event.key !== WEBSITE_SHORTCUTS_KEY) return;
  try { useWebsiteShortcuts.setState({ custom: parseCustomShortcuts(JSON.parse(event.newValue || "[]")) }); }
  catch { useWebsiteShortcuts.setState({ custom: [] }); }
});
