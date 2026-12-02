import { previewFixture } from "../scripts/tests/native-preview-fixture";
// Real components and CSS in macOS WebKit. IPC is deterministic UI test data;
// the installed browser is exercised separately for native hosting.
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@proxyshard/shardx-ui-kit";
import { AppShell } from "./widgets/AppShell/AppShell";
import { WorkspacePage } from "./pages/workspace";
import { useProfile } from "./entities/profile";
import { useWorkspace } from "./pages/workspace/state";
import { useLang } from "./shared/i18n";

const checks: string[] = [];
const calls: { command: string; args: any }[] = [];
const tabs = [{ id: "start", title: "about:blank", url: "about:blank#niuniu-start" }];
let targetId = "start";
let phase = "mount";
let latencyMs = 147;
let latencyStatus = "ok";
let blockedPreview: Promise<string> | null = null;
const send = value => window.webkit.messageHandlers.workspaceTest.postMessage(value);
window.addEventListener("error", event => send({ status: "failed", phase, checks, error: event.message }));
window.addEventListener("unhandledrejection", event => send({ status: "failed", phase, checks, error: String(event.reason) }));
globalThis.__workspaceInvoke = async (command, args) => {
  if (command === "profile_accounts_get" || command === "profile_accounts_list") return [];
  if (command === "profile_accounts_validate" || command === "profile_accounts_save") return null;
  calls.push({ command, args });
  if (command === "workspace_info") return { config_root: "/fixture/config", data_root: "/fixture/data", runtime_root: "/fixture/runtime", api_port: 40326, single_window: { available: true } };
  if (command === "profile_get") return { name: "Alpha", notes: "Account notes stay here", _meta: { id: "Alpha" }, navigator: {} };
  if (command === "workspace_native_state") return {
    activeId: "Alpha", sources: [{ profileId: "Alpha", viewId: "view-a", session: "session-a", ready: true, targetId }],
    tabs: tabs.map(tab => ({ ...tab })),
  };
  if (command === "workspace_native_tools" && args.action === "latency") return { url: JSON.parse(args.value).url, status: latencyStatus, ms: latencyStatus === "ok" ? latencyMs : undefined, httpStatus: 200, measuredAt: Date.now() };
  if (command === "workspace_native_tools" && args.action === "preview") return blockedPreview ?? previewFixture;
  if (command === "workspace_native_tools") return { bookmarked: false, zoom: 1, extensions: [] };
  if (command === "workspace_native_bounds") return null;
  if (command === "workspace_native_action") {
    if (args.action === "navigate") Object.assign(tabs.find(tab => tab.id === args.targetId), { url: args.url });
    if (args.action === "activateTab") targetId = args.targetId;
    if (args.action === "newTab") { targetId = `tab-${tabs.length}`; tabs.push({ id: targetId, title: "Website", url: args.url }); }
    return null;
  }
  throw new Error(`Unexpected site-picker IPC: ${command}`);
};
const pause = () => new Promise(resolve => setTimeout(resolve, 25));
const until = async (condition, message) => {
  const end = Date.now() + 4000;
  while (Date.now() < end) { if (condition()) return; await pause(); }
  throw new Error(message);
};
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const hit = element => {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
};
const click = async element => {
  assert(element, "button exists");
  element.scrollIntoView({ block: "nearest" });
  await pause();
  assert(hit(element), `button receives pointer input: ${element.textContent || element.getAttribute("aria-label")}`);
  element.click();
  await pause();
};
const home = () => document.querySelector<HTMLButtonElement>('[aria-label="Website home"]')!;
const picker = () => document.querySelector(".ws-site-picker");
useLang.getState().setLang("en");
useWorkspace.setState({ activeId: "Alpha", focused: false });
useProfile.setState({
  profiles: [{ id: "Alpha", name: "Alpha", notes: "Account notes stay here", tags: [], folder: "", proxy_id: null, pinned: false, extensions: [] }],
  running: { Alpha: Date.now() }, status: "ready", init: async () => {}, startProcessPolling: () => () => {},
});
let setForeground: (value: boolean) => void;
function Frame() {
  const { layout, focused } = useWorkspace();
  const [foreground, updateForeground] = useState(true);
  setForeground = updateForeground;
  return <ThemeProvider><AppShell navigationHidden={focused || !layout.navigation} focused={focused} headerHidden={!layout.header}><WorkspacePage foreground={foreground} /></AppShell></ThemeProvider>;
}
createRoot(document.getElementById("root")!).render(<Frame />);

(async () => {
  await until(picker, "website first page did not render");
  assert(!document.querySelector(".ws-launchpad"), "account launch cards were removed");
  assert(document.querySelector(".ws-account-note")?.textContent === "Account notes stay here", "notes remain in the profile sidebar");
  const accountToggle = () => document.querySelector<HTMLButtonElement>(".ws-account-toggle")!;
  const rail = document.querySelector<HTMLElement>(".ws-site-service-rail")!;
  const accounts = document.querySelector<HTMLElement>(".ws-accounts")!;
  const content = document.querySelector<HTMLElement>(".ws-content")!;
  assert(rail.closest(".ws-workspace-rail") && !rail.closest(".ws-native-browser"), "website rail is outside browser content");
  assert(rail.getBoundingClientRect().right <= accounts.getBoundingClientRect().left + 1
    && accounts.getBoundingClientRect().right <= content.getBoundingClientRect().left + 1,
    "columns are ordered website shortcuts, accounts, webpage");
  assert(hit(accountToggle()), "account toggle remains in the fixed bottom dock");
  assert(!accounts.querySelector(".ws-pane-heading"), "redundant account title strip is removed");
  assert(accounts.querySelector(".ws-account-search")!.getBoundingClientRect().top - accounts.getBoundingClientRect().top <= 12,
    "account search moves to the top of the profile pane");
  const folderTrigger = document.querySelector<HTMLElement>(".ws-account-folder button[aria-haspopup='listbox']")!;
  const folderLabel = document.querySelector<HTMLLabelElement>(".ws-account-folder label")!;
  assert(folderLabel.htmlFor === folderTrigger.id, "folder selector has an associated accessible label");
  await click(folderTrigger);
  const unfiled = [...document.querySelectorAll<HTMLElement>("[role=listbox] button")].find(item => item.textContent?.includes("Unfiled"))!;
  await click(unfiled);
  assert(folderTrigger.textContent?.includes("Unfiled"), "folder selector applies the selected option");
  await click(folderTrigger);
  await click([...document.querySelectorAll<HTMLElement>("[role=listbox] button")].find(item => item.textContent?.includes("All folders"))!);
  checks.push("account search starts at the top; labeled folder popover receives pointer input and changes filters");
  checks.push("reference column order places persistent website navigation before profiles and webpage");
  phase = "persistent-shortcut-native-overlay";
  await click(document.querySelector<HTMLElement>(".ws-site-add-shortcut")!);
  await until(() => !!document.querySelector(".ws-shortcut-dialog[open]"), "plus did not open the website manager");
  const shortcutFields = document.querySelectorAll<HTMLInputElement>(".ws-shortcut-dialog label input");
  for (const [index, value] of [[0, "Saved social"], [1, "https://example.org/social"]] as const) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(shortcutFields[index], value);
    shortcutFields[index].dispatchEvent(new Event("input", { bubbles: true })); await pause();
  }
  await click(document.querySelector<HTMLElement>(".ws-shortcut-dialog button[type=submit]")!);
  await click(document.querySelector<HTMLElement>(".ws-shortcut-dialog header button")!);
  const savedCard = [...document.querySelectorAll<HTMLElement>(".ws-site-card")].find(e => e.textContent?.includes("Saved social"))!;
  assert(savedCard && document.querySelector('.ws-site-scroll [aria-label="Saved social"]'), "one persisted website appears in both home and rail");
  await click(savedCard);
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === true, "custom website did not become native content");
  await click(document.querySelector<HTMLElement>(".ws-site-add-shortcut")!);
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === false, "native view did not yield to website manager");
  await click(document.querySelector<HTMLElement>(".ws-shortcut-dialog header button")!);
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === true, "native view did not resume after website manager");
  await click(home()); await until(picker, "home restores custom website cards");
  checks.push("saved website appears on home and rail, navigates through native IPC, and website manager suspends/restores real viewport bindings");
  for (const id of ["whatsapp", "telegram", "google", "messenger", "instagram", "facebook"]) {
    await click(document.querySelector<HTMLElement>(`.ws-site-card-${id}`)!);
    await until(() => !picker(), "website did not leave the picker");
    assert(calls.some(call => call.args?.action === "navigate" || call.args?.action === "activateTab"), "website uses real production navigation IPC");
    await click(home());
    await until(picker, "home did not restore the website picker");
  }
  checks.push("six website cards receive real WebKit hit tests and route through native browser actions");
  phase = "custom-address";
  const field = document.querySelector<HTMLInputElement>(".ws-site-search input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "example.com/custom");
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await pause();
  await click(document.querySelector<HTMLElement>(".ws-site-search button")!);
  await until(() => !picker(), "custom address did not navigate");
  assert(tabs.find(tab => tab.id === targetId)?.url === "https://example.com/custom", "custom address reaches the active profile tab");
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === true, "native viewport did not reappear");
  checks.push("custom URL submission hands the viewport back to the browser");
  phase = "slow-preview";
  let releasePreview!: (value: string) => void;
  blockedPreview = new Promise(resolve => { releasePreview = resolve; });
  const menuStart = performance.now();
  await click(document.querySelector<HTMLElement>(".ws-site-add-shortcut")!);
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === false,
    "a stalled screenshot must not keep the native surface above the menu");
  const menuDelay = performance.now() - menuStart;
  assert(menuDelay < 700, `slow-preview menu responded in ${menuDelay}ms`);
  await click(document.querySelector<HTMLElement>(".ws-shortcut-dialog header button")!);
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === true,
    "native viewport did not resume after the slow-preview menu closed");
  releasePreview(previewFixture); blockedPreview = null; await pause();
  assert(!document.querySelector(".ws-native-preview"), "late screenshots stay discarded after menu closure");
  checks.push(`stalled screenshot yields native surface in ${Math.round(menuDelay)}ms and late capture does not cover the page`);
  phase = "background-without-animation-frames";
  const animationFrame = window.requestAnimationFrame;
  try {
    // Occluded WebKit windows can pause animation frames while effects still run.
    window.requestAnimationFrame = () => 0;
    setForeground(false);
    await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === false, "background route must hide native content without an animation frame");
  } finally {
    window.requestAnimationFrame = animationFrame;
    setForeground(true);
  }
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === true, "returning to workspace restores the native viewport");
  checks.push("management route hides native content even when occluded WebKit pauses animation frames; returning restores it");
  phase = "integrated-management";
  assert(!document.querySelector(".app-sidebar"), "workspace removes the duplicate broad navigation column");
  await click(document.querySelector<HTMLElement>(".ws-management-trigger")!);
  await until(() => !!document.querySelector(".ws-management-dialog[open]"), "integrated management did not open");
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === false, "native view covers management dialog");
  for (const item of document.querySelectorAll(".ws-management-dialog .app-nav-item")) assert(hit(item), "each management option receives pointer input above native content");
  await click(document.querySelector<HTMLElement>(".ws-management-heading button")!);
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === true, "native view did not return after closing management");
  checks.push("one integrated rail exposes all nine management routes and hides/restores the native layer around its dialog");

  await click(home());
  await until(picker, "website home did not reopen");
  await until(() => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args.visible === false, "native viewport still covers the website picker");
  phase = "narrow";
  send({ type: "resize", width: 760, height: 600 });
  await until(() => window.innerWidth === 760, "minimum window resize did not reach WebKit");
  assert(document.documentElement.scrollWidth <= window.innerWidth, "website picker fits the minimum window");
  const search = document.querySelector<HTMLElement>(".ws-site-search")!;
  search.scrollIntoView({ block: "start" });
  await pause();
  assert(hit(search.querySelector("input")!), "custom address is reachable at minimum size");
  await click(document.querySelector<HTMLElement>(".ws-site-card-whatsapp")!);
  await until(() => !picker(), "narrow WhatsApp card did not navigate");
  assert(hit(document.querySelector<HTMLElement>(".ws-site-service-rail button")!), "website shortcuts remain reachable at minimum size");
  assert(hit(home()), "right-side home shortcut remains reachable at minimum size");
  checks.push("760×600 layout scrolls website cards while keeping both shortcut rails reachable");
  phase = "account-panel-reopen";
  const expandedWidth = document.querySelector(".ws-native-viewport")!.getBoundingClientRect().width;
  await click(accountToggle());
  assert(!document.querySelector(".ws-accounts") && hit(accountToggle()), "collapsed profiles leave a reachable expand control");
  assert(document.querySelector(".ws-native-viewport")!.getBoundingClientRect().width > expandedWidth, "collapsing accounts gives their width to the real viewport");
  await click(accountToggle());
  assert(!!document.querySelector(".ws-accounts"), "profiles reopen beside the native viewport");
  useWorkspace.getState().setFocused(true);
  await until(() => document.querySelector(".ws-root")!.classList.contains("ws-focused"), "focus mode did not activate");
  assert(!!document.querySelector(".ws-accounts") && hit(accountToggle()), "focus keeps the existing profiles visible");
  assert(!document.querySelector(".ws-bottom-bar") && !document.querySelector(".app-shell-header") && !document.querySelector(".ws-command-bar") && !!document.querySelector(".ws-footer-restore"), "focused browser has no other layout controls");
  await until(() => document.querySelector(".ws-page-latency")?.textContent?.includes("147 ms"), "page latency did not render");
  assert(hit(document.querySelector(".ws-page-latency")!), "latency remains visible above native content at 760x600");
  phase = "latency-colors";
  const luminance = (color: string) => {
    const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => {
      const v = value / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
  };
  for (const dark of [false, true]) {
    document.documentElement.classList.toggle("dark", dark);
    for (const [ms, hue] of [[499, 142], [500, 48], [1000, 36], [2500, 0]]) {
      latencyMs = ms;
      tabs.find(tab => tab.id === targetId)!.url = `https://example.com/latency-${dark}-${ms}`;
      await until(() => document.querySelector(".ws-page-latency")?.textContent?.includes(`${ms} ms`), "updated latency did not render");
      const badge = document.querySelector<HTMLOutputElement>(".ws-page-latency")!;
      assert(Number(badge.style.getPropertyValue("--ws-latency-hue")) === hue, "real browser output applies measured latency hue");
      const style = getComputedStyle(badge);
      const a = luminance(style.color), b = luminance(style.backgroundColor);
      assert((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, "latency text meets 4.5:1 contrast in both themes");
      assert(hit(badge), "colored latency stays visible without clipping at 760x600");
    }
  }
  latencyStatus = "timeout";
  tabs.find(tab => tab.id === targetId)!.url = "https://example.com/latency-timeout";
  await until(() => document.querySelector<HTMLOutputElement>(".ws-page-latency")?.dataset.status === "timeout", "timeout did not render");
  assert(document.querySelector<HTMLOutputElement>(".ws-page-latency")!.style.getPropertyValue("--ws-latency-hue") === "0", "timeout uses red");
  latencyStatus = "unavailable";
  tabs.find(tab => tab.id === targetId)!.url = "https://example.com/latency-unavailable";
  await until(() => document.querySelector<HTMLOutputElement>(".ws-page-latency")?.dataset.status === "unavailable", "unavailable did not render");
  assert(document.querySelector<HTMLOutputElement>(".ws-page-latency")!.dataset.colored === "false", "unavailable measurements stay neutral");
  checks.push("real latency output uses green below 500ms, continuous amber-to-red above it, red timeout and neutral unavailable; both themes exceed 4.5:1 contrast");
  document.documentElement.classList.remove("dark");
  latencyStatus = "ok";
  await click(accountToggle());
  assert(!document.querySelector(".ws-accounts") && useWorkspace.getState().focused, "collapse stays focused");
  await click(accountToggle());
  assert(!!document.querySelector(".ws-accounts") && !useWorkspace.getState().focused, "home restores profiles and management");
  assert(hit(rail.querySelector("button")!) && hit(home()), "reopening accounts preserves website and right-side controls");
  checks.push("collapsed and focused native browsers reopen accounts at 760×600 without losing either shortcut rail");
  phase = "new-tab";
  await click(document.querySelector<HTMLElement>('[aria-label="Full browser"]')!);
  await click(document.querySelector<HTMLElement>('[aria-label="New tab"]')!);
  assert(tabs.find(tab => tab.id === targetId)?.url === "https://www.google.com/", "ordinary new tab retains Google");
  checks.push("new tabs retain Google while launch and home use the website picker");
  send({ status: "passed", checks, fixtureOnly: true, nativeHostingAccepted: false });
})().catch(error => send({ status: "failed", phase, checks, error: String(error), visibility: document.visibilityState, lastBounds: calls.filter(c => c.command === "workspace_native_bounds").at(-1), previewCalls: calls.filter(c => c.command === "workspace_native_tools" && c.args.action === "preview").length, previewComplete: document.querySelector<HTMLImageElement>(".ws-native-preview")?.complete, text: document.body.innerText }));
