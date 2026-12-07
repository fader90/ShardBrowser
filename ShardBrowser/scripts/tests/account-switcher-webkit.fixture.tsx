import { previewFixture } from "../scripts/tests/native-preview-fixture";
// Real React components and hit-testing in WKWebView; deterministic native IPC.
import React from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@proxyshard/shardx-ui-kit";
import { WorkspacePage } from "./pages/workspace";
import { AppShell } from "./widgets/AppShell/AppShell";
import { useWorkspace } from "./pages/workspace/state";
import { defaultWorkspaceLayout } from "./pages/workspace/model";
import { useProfile } from "./entities/profile";
import { useLang } from "./shared/i18n";

const checks: string[] = [];
const timings: number[] = [];
const calls: { command: string; args: any }[] = [];
const send = value => window.webkit.messageHandlers.workspaceTest.postMessage(value);
window.addEventListener("error", event => send({ status: "failed", checks, error: event.message }));
window.addEventListener("unhandledrejection", event => send({ status: "failed", checks, error: String(event.reason) }));
const profiles = Array.from({ length: 10 }, (_, index) => ({
  id: `account-${index}`, name: index < 2 ? "Same name" : `Account ${index}`,
  folder: index < 2 ? "Shop" : index < 7 ? "Team" : "", color: index === 0 ? "#724FFF" : "#2FCB80",
  tags: [], notes: index === 1 ? "searchable note" : "", pinned: index === 1, proxy_id: null, extensions: [],
}));
const running = Object.fromEntries(profiles.slice(0, 3).map(profile => [profile.id, Date.now()]));
globalThis.__workspaceInvoke = async (command, args) => {
  if (command === "profile_accounts_get" || command === "profile_accounts_list") return [];
  if (command === "profile_accounts_validate" || command === "profile_accounts_save") return null;
  calls.push({ command, args });
  const activeId = useWorkspace.getState().activeId;
  if (command === "profile_get") return { name: profiles.find(profile => profile.id === args.id)?.name, _meta: { id: args.id }, navigator: {} };
  if (command === "workspace_info") return { single_window: { available: true } };
  if (command === "workspace_native_state") return {
    activeId, sources: Object.keys(running).map(id => ({ profileId: id, viewId: `view-${id}`, session: `session-${id}`, ready: true, targetId: id })),
    tabs: [{ id: activeId, title: "Example Domain", url: "https://example.com/" }],
  };
  if (command === "workspace_native_bounds" || command === "workspace_native_action") return null;
  if (command === "workspace_native_tools" && args.action === "preview") return previewFixture;
  if (command === "workspace_native_tools") return args.action === "latency"
    ? { url: "https://example.com/", status: "ok", ms: 42 } : { bookmarked: false, zoom: 1, extensions: [] };
  throw new Error(`Unexpected IPC ${command}`);
};
const pause = () => new Promise(resolve => setTimeout(resolve, 25));
const until = async (condition, message) => {
  const end = Date.now() + 3000;
  while (Date.now() < end) { if (condition()) return; await pause(); }
  throw new Error(message);
};
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const hit = element => {
  const r = element.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
};
const click = async element => {
  assert(element, "click target exists");
  element.scrollIntoView({ block: "nearest" }); await pause();
  assert(hit(element), `pointer reaches ${element.textContent || element.getAttribute("aria-label")}`);
  element.click(); await pause();
};
const group = name => document.querySelector<HTMLButtonElement>(`.ws-switch-groups [data-folder="${name}"]`)!;
const account = id => document.querySelector<HTMLButtonElement>(`.ws-switch-accounts [data-account-id="${id}"]`)!;
const open = async () => {
  await click(document.querySelector(".ws-switch-trigger"));
  assert(document.querySelector(".ws-switch-dialog[open]"), "switch dialog opens in top layer");
};
const lastBounds = () => calls.filter(call => call.command === "workspace_native_bounds").at(-1)?.args;
useLang.getState().setLang("en");
useProfile.setState({
  profiles, running, unreadCounts: { "account-1": 125 }, folderRegistry: ["Shop", "Team", "Empty"],
  status: "ready", init: async () => {}, startProcessPolling: () => () => {},
});
useWorkspace.setState({ activeId: "account-0", focused: false, layout: { ...defaultWorkspaceLayout, header: true, footer: true } });
function Frame() {
  const { focused, layout } = useWorkspace();
  return <ThemeProvider><AppShell focused={focused} navigationHidden={!layout.navigation} headerHidden={!layout.header}><WorkspacePage /></AppShell></ThemeProvider>;
}
createRoot(document.getElementById("root")!).render(<Frame />);

(async () => {
  await until(() => lastBounds()?.visible, "native viewport did not become visible");
  assert(document.querySelectorAll(".ws-focus-toggle").length === 0 && !!document.querySelector(".ws-workspace-rail .ws-home-toggle"),
    "one fixed home action integrates focus and profiles");
  const icon = document.querySelector('.ws-account-row.is-active svg[data-profile-color="#724FFF"]');
  assert(icon?.querySelector('rect[fill="#724FFF"]')
    && icon.querySelector('path[d^="M164 199C105 199 74 157 77 102"]')
    && icon.querySelector('rect[fill="#B9D9FF"]'), "account avatar renders approved A horns and muzzle with the selected accent, not a name initial");
  const content = document.querySelector(".ws-native-viewport")!;
  const originalY = content.getBoundingClientRect().top;
  const layoutToggle = async (key: string) => {
    const summary = document.querySelector<HTMLElement>(".ws-root details:has(.ws-layout-menu) summary")!;
    await click(summary);
    const input = [...document.querySelectorAll<HTMLInputElement>(".ws-layout-menu input")].find(input => input.parentElement?.textContent === key)!;
    await click(input);
    const details = document.querySelector<HTMLDetailsElement>("details:has(.ws-layout-menu)")!;
    if (details?.open) { details.open = false; await pause(); }
  };
  await layoutToggle("Header");
  assert(!document.querySelector(".app-shell-header") && !document.querySelector(".ws-content-heading"), "top toggle removes both red-box areas completely");
  assert(content.getBoundingClientRect().top < originalY, "content moves upward after top rows disappear");
  await layoutToggle("Header");
  assert(!document.querySelector(".app-shell-header") && document.querySelector(".ws-content-heading"), "top toolbar restores only the compact account row, never the removed workspace strip");
  await layoutToggle("Footer");
  assert(!document.querySelector(".ws-command-bar") && !document.querySelector(".ws-switch-trigger"), "status toggle removes the entire bottom dock");
  assert(hit(document.querySelector(".ws-footer-restore")), "fixed rail keeps a hit-testable recovery entry");
  await click(document.querySelector(".ws-footer-restore"));
  assert(document.querySelector(".ws-bottom-bar"), "rail entry restores bottom controls");
  checks.push("single focus action; selected-color bull avatar; whole top and bottom rows hide and restore through real controls");

  await click(document.querySelector(".ws-layout-control summary"));
  assert(document.querySelector<HTMLDetailsElement>(".ws-layout-control")?.open, "layout menu opens before switching");
  await open();
  assert(!document.querySelector<HTMLDetailsElement>(".ws-layout-control")?.open, "opening account switch dismisses the previous layout overlay");
  await until(() => lastBounds()?.visible === false, "native browser did not suspend behind account dialog");
  assert(document.querySelector<HTMLImageElement>(".ws-native-preview")?.complete, "decoded webpage preview remains under account dialog instead of a white viewport");
  useProfile.setState({ unreadCounts: { "account-0": 5, "account-1": 6 } }); await pause();
  assert(document.querySelector(".ws-switch-trigger .ws-unread-badge")?.textContent === "11", "bottom trigger sums both running accounts without reopening");
  assert(account("account-1").querySelector(".ws-unread-badge")?.textContent === "6", "open account dialog updates counts live");
  useProfile.setState({ unreadCounts: { "account-1": 125 } }); await pause();
  assert(document.activeElement === document.querySelector(".ws-switch-dialog input"), "search receives initial focus");
  assert(group("folder:Empty") && group("folder:").textContent?.includes("3"), "empty and unfiled groups remain available");
  assert(document.querySelectorAll(".ws-switch-accounts button").length === 2, "opening highlights the current account group");
  assert(document.querySelector(".ws-switch-accounts button") === account("account-1"), "pinned account sorts first within its group");
  assert(account("account-1").querySelector(".ws-unread-badge")?.textContent === "99+", "quick switch displays unread counts");
  await click(group("folder:Empty"));
  assert(!document.querySelector(".ws-switch-accounts button") && document.querySelector(".ws-switch-accounts [role=status]"), "empty group has an honest empty state");
  assert(useWorkspace.getState().activeId === "account-0", "group selection does not change or launch an account");
  await click(group("folder:Shop"));
  group("folder:Shop").focus();
  group("folder:Shop").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  assert(document.activeElement === group("folder:Team"), "arrow navigation moves among group buttons");
  const search = document.querySelector<HTMLInputElement>(".ws-switch-dialog input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "searchable note");
  search.dispatchEvent(new Event("input", { bubbles: true })); await pause();
  assert(document.querySelectorAll(".ws-switch-accounts button").length === 1 && account("account-1"), "search matches notes in current group");
  await click(account("account-1"));
  await until(() => useWorkspace.getState().activeId === "account-1" && lastBounds()?.visible, "selection did not restore selected native viewport");
  assert(!document.querySelector(".ws-switch-dialog") && document.activeElement === document.querySelector(".ws-switch-trigger"), "ID-based same-name selection closes and restores focus");
  assert(!document.querySelector(".ws-native-preview"), "modal close releases preview memory and restores live surface");
  checks.push("decoded modal background, live bottom/account unread counts, group counts, empty groups, pinned ordering, unread counts, note search, keyboard movement, same-name ID selection and native suspension");
  const count = calls.filter(call => call.command === "profile_get").length;
  for (const id of ["account-0", "account-1", "account-0", "account-1", "account-0", "account-1"]) {
    await open();
    const start = performance.now();
    await click(account(id));
    await until(() => useWorkspace.getState().activeId === id && lastBounds()?.binding.profileId === id && lastBounds()?.visible, "switch failed");
    timings.push(Math.round((performance.now() - start) * 10) / 10);
  }
  assert(calls.filter(call => call.command === "profile_get").length === count, "repeated switching uses cached details without extra profile reads");
  assert(!calls.some(call => ["launch", "launch_single_window"].includes(call.command)), "switching never launches a browser");
  assert(timings.every(ms => ms < 500), "every click-to-updated-viewport fixture switch is under 500ms");
  await open();
  const empty = "folder:Empty";
  await click(group(empty));
  useProfile.setState({ folderRegistry: ["Shop", "Team"] }); await pause();
  assert(group("all").getAttribute("aria-pressed") === "true", "deleted group falls back to all accounts");
  document.querySelector(".ws-switch-dialog")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await pause();
  assert(!document.querySelector(".ws-switch-dialog") && !useWorkspace.getState().focused, "Escape dismisses only the popup");
  checks.push("six alternating selections retain correct bindings, warm cache and sub-500ms fixture response; removed groups and Escape recover correctly");
  send({ type: "resize", width: 760, height: 600 });
  await until(() => window.innerWidth === 760, "minimum window resize failed");
  await open();
  for (const element of document.querySelectorAll(".ws-switch-dialog, .ws-switch-heading button, .ws-switch-groups button, .ws-switch-accounts button")) {
    element.scrollIntoView({ block: "nearest" }); await pause();
    assert(hit(element), "minimum-window popup controls receive pointer input");
  }
  const r = document.querySelector(".ws-switch-dialog")!.getBoundingClientRect();
  assert(r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight, "popup stays within 760x600");
  checks.push("760x600 popup stays within the viewport with hit-testable groups and accounts");
  send({ status: "passed", checks, timings, fixtureOnly: true, nativeHostingAccepted: false });
})().catch(error => send({ status: "failed", checks, error: String(error), text: document.body.innerText }));
