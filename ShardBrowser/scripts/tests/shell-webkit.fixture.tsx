// Real app routes and shell in system WebKit; native IPC uses isolated test data.
import React from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@proxyshard/shardx-ui-kit";
import { App } from "./app/App";
import { useWorkspace } from "./pages/workspace/state";
import { useProfile } from "./entities/profile";
import { t, useLang } from "./shared/i18n";
import { navigationGroups } from "./shared/model/navigation-items";

const checks: string[] = [];
const timings: { action: string; domReadyMs: number }[] = [];
let phase = "mount";
const records = ["Alpha", "Beta"].map((id) => ({ name: id, _meta: { id, extensions: [] }, navigator: { user_agent: `${id}-agent` } }));
const profiles = records.map((record) => ({ id: record._meta.id, name: record.name, tags: [], folder: "", proxy_id: null, pinned: false, extensions: [] }));
const calls: string[] = [];
window.__TAURI_INTERNALS__ = {};
globalThis.__workspaceInvoke = async (command, args) => {
  if (command === "profile_accounts_get" || command === "profile_accounts_list") return [];
  if (command === "profile_accounts_validate" || command === "profile_accounts_save") return null;
  calls.push(command);
  if (command === "profile_get") return structuredClone(records.find((record) => record._meta.id === args.id));
  if (command === "profile_list") return profiles;
  if (["proxy_list", "fingerprint_list", "extension_list", "gpu_compat_report", "process_list", "trash_list", "bookmark_list", "helper_profiles"].includes(command)) return [];
  if (command === "workspace_info") return { config_root: "/fixture/config", data_root: "/fixture/data", runtime_root: "/fixture/runtime", api_port: 40326, view_transport: "engine_native_abi_pending", single_window: { available: false, transport: "engine_native_abi_pending", engine_version: "158.0.8127.36", engine_build: "4", reason: "fixed engine native view ABI pending" } };
  if (command === "host_screen") return [1280, 800];
  if (command === "license_status") return { state: "unactivated", can_launch: false, device_id: "fixture-device", server_url: "", expires_at: null, last_verified_at: null, upstream_proxy_enabled: false, upstream_proxy_count: 0 };
  if (command === "settings_get") return { browser_path: null, theme: "dark", geo_checker: "ipwho.is", screen_resolution_mode: "fingerprint", helper_enabled: false, helper_triggers: [], extra_args: "", api_enabled: true, api_port: 40326 };
  if (command === "settings_load_error") return null;
  if (command === "data_root_get") return { path: "/fixture/data", custom: false };
  throw new Error(`Unexpected shell fixture IPC: ${command}`);
};
const send = (value) => window.webkit.messageHandlers.workspaceTest.postMessage(value);
window.addEventListener("error", (event) => send({
  status: "failed",
  phase,
  checks,
  error: event.error?.stack || event.message,
  source: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined,
}));
window.addEventListener("unhandledrejection", (event) => send({ status: "failed", phase, checks, error: String(event.reason) }));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const pause = () => new Promise((resolve) => setTimeout(resolve, 25));
const until = async (work, message) => {
  const end = Date.now() + 3000;
  while (Date.now() < end) { if (work()) return; await pause(); }
  throw new Error(message);
};
const nav = (title) => document.querySelector<HTMLButtonElement>(`.app-nav-item[title="${title}"]`)!;
const hit = (element: Element) => {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0
    && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
};
const openManagement = async () => {
  const trigger = document.querySelector<HTMLButtonElement>(".ws-root:not([hidden]) .ws-management-trigger");
  if (trigger && !document.querySelector(".ws-management-dialog[open]")) {
    assert(hit(trigger), "integrated management entry receives pointer input");
    trigger.click(); await pause();
  }
};
const go = async (title) => {
  await openManagement();
  const target = nav(title); assert(target, `navigation target ${title}`);
  target.scrollIntoView({ block: "nearest" });
  await pause();
  assert(hit(target), `navigation target ${title} receives pointer input`);
  const expected = navigationGroups.flatMap(group => group.items).find(item => t(item.labelKey) === title)?.id;
  assert(expected, `navigation route mapping ${title}`);
  const start = performance.now();
  target.click();
  // A workspace navigation lives in a transient dialog, which correctly
  // unmounts after selection. Verify the actual routed shell, not that dialog.
  await until(() => document.querySelector<HTMLElement>(".app-shell")?.dataset.section === expected, `route ${title} did not activate`);
  await new Promise(requestAnimationFrame);
  const selected = nav(title);
  if (selected && hit(selected)) assert(selected.getAttribute("aria-current") === "page", `route ${title} announces its active navigation`);
  timings.push({ action: `route:${title}`, domReadyMs: Math.round((performance.now() - start) * 10) / 10 });
};
globalThis.__workspaceVersion = "fixture-new-version";
localStorage.setItem("shardx-patchlog-seen-version", "fixture-old-version");
localStorage.setItem("shardx-patchlog-unread-count", "0");
useLang.getState().setLang("en");
useWorkspace.getState().updateLayout({ header: true, footer: true });
createRoot(document.getElementById("root")!).render(<ThemeProvider><App /></ThemeProvider>);

(async () => {
  await until(() => !!document.querySelector(".ws-account"), "workspace did not load");
  await until(() => localStorage.getItem("shardx-patchlog-seen-version") === "fixture-new-version", "update announcement did not finish");
  assert(document.querySelector(".ws-accounts") && !document.querySelector(".ws-bottom-bar") && !document.querySelector(".app-shell-header"), "fresh launch defaults to focused profiles without other layout controls");
  document.querySelector<HTMLButtonElement>(".ws-footer-restore")!.click(); await pause();
  await openManagement();
  assert(nav("Account workspace").getAttribute("aria-current") === "page", "fresh launches land on the account workspace");
  assert(localStorage.getItem("shardx-patchlog-unread-count") === null, "updates clear stale release indicators without adding a Dock reminder");
  checks.push("first launch after an update preserves the account landing page and clears stale release reminders");
  assert(document.querySelector('button[aria-label="Quick account switch"]'), "the landing page exposes direct account switching");
  const shell = document.querySelector(".app-shell")!;
  const rail = document.querySelector(".ws-workspace-rail")!;
  assert(!document.querySelector(".app-sidebar"), "workspace has no duplicate broad management column");
  const stage = document.querySelector(".ws-stage")!;
  const status = document.querySelector(".app-license-status")!;
  const main = document.querySelector("main")!;
  const workspace = document.querySelector<HTMLElement>(".ws-root")!;
  const workspaceInfoCalls = calls.filter(command => command === "workspace_info").length;
  assert(main.getBoundingClientRect().left === 0, "workspace uses the full shell width");
  assert(shell && rail && stage && status && !document.querySelector(".ws-stage-header"), "one shared shell surrounds the compact workspace without an extra title strip");
  const primary = document.querySelector<HTMLElement>(".ws-primary")!;
  const color = document.createElement("i");
  color.style.backgroundColor = "var(--color-primary-base)";
  document.body.append(color);
  assert(getComputedStyle(primary).backgroundColor === getComputedStyle(color).backgroundColor, "workspace primary action uses the resolved UI kit color");
  color.remove();
  assert(getComputedStyle(nav("Account workspace")).backgroundColor !== "rgba(0, 0, 0, 0)", "selected navigation has a real background");
  document.querySelector<HTMLButtonElement>(".ws-management-heading button")!.click(); await pause();
  const checkBottomLayout = async () => {
    const dock = document.querySelector<HTMLElement>(".ws-dock")!;
    const footer = document.querySelector<HTMLElement>(".ws-footer")!;
    const dockRect = dock.getBoundingClientRect(), footerRect = footer.getBoundingClientRect();
    assert(hit(dock) && hit(footer), "both bottom control and process status regions receive pointer input");
    assert(dockRect.left < footerRect.left && dockRect.right <= footerRect.left,
      "account/layout/focus controls sit left of right-aligned process status without overlapping");
    assert(footerRect.right <= window.innerWidth, "right-aligned process status stays inside the viewport");
    const details = document.querySelector<HTMLDetailsElement>(".ws-rail-controls .ws-layout-control")!;
    const summary = details.querySelector<HTMLElement>("summary")!;
    assert(hit(summary), "bottom layout trigger receives pointer input");
    summary.click(); await pause();
    const menu = details.querySelector<HTMLElement>(".ws-layout-menu")!;
    const menuRect = menu.getBoundingClientRect();
    assert(details.open && menuRect.left >= 0 && menuRect.right <= window.innerWidth && menuRect.top >= 0,
      "left-side layout popover opens upward inside the viewport");
    for (const control of menu.querySelectorAll("label, button")) assert(hit(control), "all layout choices receive pointer input");
    details.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await pause();
    assert(!details.open, "Escape closes the layout popover without entering focus");
  };
  await checkBottomLayout();
  checks.push("desktop bottom controls align left, process status aligns right and upward layout choices receive pointer input");
  const switcher = document.querySelector<HTMLButtonElement>('button[aria-label="Quick account switch"]')!;
  switcher.click(); await pause();
  document.querySelector<HTMLButtonElement>('[data-folder="all"]')!.click(); await pause();
  document.querySelector<HTMLButtonElement>('[data-account-id="Beta"]')!.click();
  await until(() => document.querySelector(".ws-content-heading h2")?.textContent === "Beta", "Beta did not load");
  const scroll = document.querySelector<HTMLElement>(".ws-content")!;
  scroll.scrollTop = 120;
  const savedScroll = scroll.scrollTop;
  assert(savedScroll > 0, "workspace has a real scroll position to restore");
  phase = "all-routes";
  for (const title of ["Browsers", "Proxies", "Fingerprints", "Extensions", "Bookmarks", "What's new", "Trash", "Settings"]) {
    if (title === "What's new") localStorage.setItem("shardx-patchlog-unread-count", "1");
    await go(title);
    if (title === "What's new") assert(localStorage.getItem("shardx-patchlog-unread-count") === null, "opening release notes clears the reminder before leaving the page");
    assert(document.querySelector(".ws-root") === workspace && workspace.hidden, `${title} retains the hidden workbench instead of remounting it`);
    assert(document.querySelector(".app-shell") === shell && document.querySelector(".ws-workspace-rail") === rail && document.querySelector(".ws-stage") === stage, `${title} preserves the frame nodes`);
    assert(document.querySelector(".app-license-status") === status, `${title} preserves the status subscription`);
    assert(document.querySelectorAll("main").length === 1 && document.querySelectorAll(".app-navigation").length === 1 && document.querySelectorAll("h1").length === 1, `${title} has one main, navigation and heading`);
    assert(main.getBoundingClientRect().left === document.querySelector(".app-sidebar")!.getBoundingClientRect().right, `${title} keeps management content beside its navigation`);
    assert(nav(title).getAttribute("aria-current") === "page", `${title} announces the active page`);
    assert(document.documentElement.scrollWidth <= window.innerWidth, `${title} contains horizontal table overflow`);
    if (["Fingerprints", "Trash", "Settings", "What's new"].includes(title)) assert(!main.querySelector(".page-search"), `${title} does not expose an inert search field`);
  }
  checks.push("all nine routes retain one shell; workspace merges management into its website rail");
  await go("Account workspace");
  await until(() => document.querySelector(".ws-content-heading h2")?.textContent === "Beta", "route return lost account selection");
  assert(document.querySelector(".ws-root") === workspace && !workspace.hidden, "route return reuses the same workbench node");
  assert(calls.filter(command => command === "workspace_info").length === workspaceInfoCalls, "route return does not repeat native capability initialization");
  assert(document.querySelector<HTMLElement>(".ws-content")!.scrollTop === savedScroll, "route return restores workspace scroll");
  checks.push("management round-trip preserves workbench DOM, cached capability, active account and real scroll position");
  phase = "repeat-navigation";
  for (let index = 0; index < 3; index++) {
    phase = `repeat-navigation-${index + 1}-proxies`;
    await go("Proxies");
    phase = `repeat-navigation-${index + 1}-workspace`;
    await go("Account workspace");
    assert(document.querySelector(".app-shell") === shell && document.querySelector(".ws-workspace-rail") === rail && document.querySelector(".ws-content-heading h2")?.textContent === "Beta", `navigation round-trip ${index + 1}`);
  }
  const quick = document.querySelector<HTMLButtonElement>('button[aria-label="Quick account switch"]')!;
  for (let index = 0; index < 6; index++) {
    phase = `account-switch-${index + 1}`;
    const next = index % 2 === 0 ? "Alpha" : "Beta";
    const start = performance.now();
    quick.click(); await pause();
    document.querySelector<HTMLButtonElement>('[data-folder="all"]')!.click(); await pause();
    document.querySelector<HTMLButtonElement>(`[data-account-id="${next}"]`)!.click();
    await until(() => document.querySelector(".ws-content-heading h2")?.textContent === next, `account switch ${index + 1}`);
    await new Promise(requestAnimationFrame);
    timings.push({ action: `account:${next}`, domReadyMs: Math.round((performance.now() - start) * 10) / 10 });
  }
  assert(document.querySelector(".ws-content-heading h2")?.textContent === "Beta", "alternating account switches end on Beta");
  checks.push("3 management/workspace round-trips and 6 account switches keep the same frame (launcher UI only)");
  phase = "theme";
  const before = document.documentElement.dataset.theme;
  document.querySelector<HTMLButtonElement>(".app-theme-switch")!.click(); await pause();
  const after = document.documentElement.dataset.theme;
  assert(before !== after, "theme changes through the common rail");
  await go("Settings");
  assert(document.documentElement.dataset.theme === after, "theme persists across routes");
  await go("Account workspace");
  checks.push("one theme switch applies to workspace and management pages");
  phase = "narrow";
  send({ type: "resize", width: 760, height: 600 });
  await until(() => window.innerWidth === 760, "native narrow resize did not reach WebKit");
  for (const title of ["Account workspace", "Browsers", "Extensions", "Settings", "Account workspace"]) {
    await go(title);
    assert(document.documentElement.scrollWidth <= window.innerWidth, `${title} does not overflow the minimum window`);
    assert(main.getBoundingClientRect().right <= window.innerWidth, `${title} remains inside the minimum window`);
    assert(document.querySelector(".ws-workspace-rail") === rail, `${title} keeps the shared rail at minimum size`);
  }
  await checkBottomLayout();
  checks.push("760x600 bottom controls and process status stay separate and the left-side layout popover remains hit-testable");
  assert(!calls.includes("runtime_install") && !calls.includes("launch"), "UI tests never install an engine or start a browser");
  checks.push("native 760x600 resize keeps one frame and contains every tested page");
  assert(useProfile.getState().profiles.length === 2, "route changes preserve the profiles");
  assert(timings.every(sample => sample.domReadyMs < 500), "each tested UI switch reaches its updated DOM within 500 ms");
  send({ status: "passed", checks, timings, fixtureOnly: true, nativeHostingAccepted: false });
})().catch((error) => send({ status: "failed", phase, checks, error: String(error), text: document.body.innerText, calls }));
