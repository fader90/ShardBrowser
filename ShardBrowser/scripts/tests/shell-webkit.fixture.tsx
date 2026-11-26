// Real app routes and shell in system WebKit; native IPC uses isolated test data.
import React from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@proxyshard/shardx-ui-kit";
import { App } from "./app/App";
import { useProfile } from "./entities/profile";
import { useLang } from "./shared/i18n";

const checks: string[] = [];
let phase = "mount";
const records = ["Alpha", "Beta"].map((id) => ({ name: id, _meta: { id, extensions: [] }, navigator: { user_agent: `${id}-agent` } }));
const profiles = records.map((record) => ({ id: record._meta.id, name: record.name, tags: [], folder: "", proxy_id: null, pinned: false, extensions: [] }));
const calls: string[] = [];
window.__TAURI_INTERNALS__ = {};
globalThis.__workspaceInvoke = async (command, args) => {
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
window.addEventListener("error", (event) => send({ status: "failed", phase, checks, error: event.message }));
window.addEventListener("unhandledrejection", (event) => send({ status: "failed", phase, checks, error: String(event.reason) }));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const pause = () => new Promise((resolve) => setTimeout(resolve, 25));
const until = async (work, message) => {
  const end = Date.now() + 3000;
  while (Date.now() < end) { if (work()) return; await pause(); }
  throw new Error(message);
};
const nav = (title) => document.querySelector<HTMLButtonElement>(`.app-nav-item[title="${title}"]`)!;
const go = async (title) => { const target = nav(title); assert(target, `navigation target ${title}`); target.click(); await pause(); };
useLang.getState().setLang("en");
createRoot(document.getElementById("root")!).render(<ThemeProvider><App /></ThemeProvider>);

(async () => {
  await until(() => document.querySelector(".ws-content-heading h2")?.textContent === "Alpha", "workspace did not load");
  const shell = document.querySelector(".app-shell")!;
  const rail = document.querySelector(".app-sidebar")!;
  const header = document.querySelector(".app-shell-header")!;
  const status = document.querySelector(".app-license-status")!;
  const main = document.querySelector("main")!;
  const left = main.getBoundingClientRect().left;
  assert(shell && rail && header && status, "one shared shell surrounds the workspace");
  const primary = document.querySelector<HTMLElement>(".ws-primary")!;
  const color = document.createElement("i");
  color.style.backgroundColor = "var(--color-primary-base)";
  document.body.append(color);
  assert(getComputedStyle(primary).backgroundColor === getComputedStyle(color).backgroundColor, "workspace primary action uses the resolved UI kit color");
  color.remove();
  assert(getComputedStyle(nav("Account workspace")).backgroundColor !== "rgba(0, 0, 0, 0)", "selected navigation has a real background");
  const switcher = document.querySelector<HTMLSelectElement>('select[aria-label="Quick account switch"]')!;
  switcher.value = "Beta"; switcher.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => document.querySelector(".ws-content-heading h2")?.textContent === "Beta", "Beta did not load");
  const scroll = document.querySelector<HTMLElement>(".ws-content")!;
  scroll.scrollTop = 120;
  const savedScroll = scroll.scrollTop;
  assert(savedScroll > 0, "workspace has a real scroll position to restore");
  phase = "all-routes";
  for (const title of ["Browsers", "Proxies", "Fingerprints", "Extensions", "Bookmarks", "What's new", "Trash", "Settings"]) {
    await go(title);
    assert(document.querySelector(".app-shell") === shell && document.querySelector(".app-sidebar") === rail && document.querySelector(".app-shell-header") === header, `${title} preserves the frame nodes`);
    assert(document.querySelector(".app-license-status") === status, `${title} preserves the status subscription`);
    assert(document.querySelectorAll("main").length === 1 && document.querySelectorAll(".app-navigation").length === 1 && document.querySelectorAll("h1").length === 1, `${title} has one main, navigation and heading`);
    assert(main.getBoundingClientRect().left === left, `${title} preserves the content origin`);
    assert(nav(title).getAttribute("aria-current") === "page", `${title} announces the active page`);
    assert(document.documentElement.scrollWidth <= window.innerWidth, `${title} contains horizontal table overflow`);
    if (["Fingerprints", "Trash", "Settings", "What's new"].includes(title)) assert(!main.querySelector(".page-search"), `${title} does not expose an inert search field`);
  }
  checks.push("all nine routes share persistent navigation, status, content origin and page headings");
  await go("Account workspace");
  await until(() => document.querySelector(".ws-content-heading h2")?.textContent === "Beta", "route return lost account selection");
  assert(document.querySelector<HTMLElement>(".ws-content")!.scrollTop === savedScroll, "route return restores workspace scroll");
  checks.push("management round-trip preserves active account and real scroll position");
  phase = "repeat-navigation";
  for (let index = 0; index < 10; index++) {
    await go("Proxies"); await go("Account workspace");
    assert(document.querySelector(".app-shell") === shell && document.querySelector(".app-sidebar") === rail && document.querySelector(".ws-content-heading h2")?.textContent === "Beta", `navigation round-trip ${index + 1}`);
  }
  const quick = document.querySelector<HTMLSelectElement>('select[aria-label="Quick account switch"]')!;
  for (let index = 0; index < 100; index++) {
    const next = index % 2 === 0 ? "Alpha" : "Beta";
    quick.value = next; quick.dispatchEvent(new Event("change", { bubbles: true }));
    await until(() => document.querySelector(".ws-content-heading h2")?.textContent === next, `account switch ${index + 1}`);
  }
  assert(document.querySelector(".ws-content-heading h2")?.textContent === "Beta", "100 account switches end on Beta");
  checks.push("10 management/workspace round-trips and 100 account switches keep the same frame (launcher UI only)");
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
    assert(document.querySelector(".app-sidebar") === rail, `${title} keeps the shared rail at minimum size`);
  }
  assert(!calls.includes("runtime_install") && !calls.includes("launch"), "UI tests never install an engine or start a browser");
  checks.push("native 760x600 resize keeps one frame and contains every tested page");
  assert(useProfile.getState().profiles.length === 2, "route changes preserve the profiles");
  send({ status: "passed", checks, fixtureOnly: true, nativeHostingAccepted: false });
})().catch((error) => send({ status: "failed", phase, checks, error: String(error), text: document.body.innerText, calls }));
