import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { join } from "node:path";
import React, { act } from "react";
const { JSDOM } = createRequire(import.meta.url)("jsdom");
const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost/" });
for (const key of ["window", "document", "localStorage", "HTMLElement", "HTMLDialogElement", "Event", "KeyboardEvent", "MouseEvent"]) globalThis[key] = dom.window[key];
Object.defineProperty(globalThis, "navigator", { value: process.env.NIUNIU_TEST_OS === "Windows"
  ? { userAgent: "Windows" } : dom.window.navigator, configurable: true });
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
// React's input-event support is detected when react-dom initializes.
// Install the DOM first so custom-address tests exercise the browser event path.
const { createRoot } = await import("react-dom/client");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
const directory = await mkdtemp(fileURLToPath(new URL(".workspace-dom-", import.meta.url)));
const nativeListeners = new Map();
globalThis.__workspaceListen = async (event, handler) => {
  if (!nativeListeners.has(event)) nativeListeners.set(event, new Set());
  nativeListeners.get(event).add(handler);
  return () => nativeListeners.get(event)?.delete(handler);
};
const emitNative = async (event, payload) => {
  await act(async () => { for (const handler of nativeListeners.get(event) ?? []) handler({ payload }); });
};
test.after(() => rm(directory, { recursive: true, force: true }));
const sourceRoot = fileURLToPath(new URL("../../src/", import.meta.url));
const result = await build({
  stdin: { contents: `export { FirstRunGate } from './widgets/FirstRunGate/FirstRunGate'; export { WorkspacePage } from './pages/workspace/index'; export { NativeBrowserPane } from './pages/workspace/NativeBrowserPane'; export { useWorkspace } from './pages/workspace/state'; export { AppShell } from './widgets/AppShell/AppShell'; export { ThemeProvider } from '@proxyshard/shardx-ui-kit'; export { useProfile } from './entities/profile'; export { useNav } from './shared/model/navigation'; export { useLang } from './shared/i18n';`, resolveDir: sourceRoot, loader: "tsx" },
  bundle: true, write: false, format: "esm", platform: "node", packages: "external", loader: { ".css": "empty" }, jsx: "automatic",
  plugins: [{ name: "test-only-native-ipc", setup(builder) {
    builder.onResolve({ filter: /^@proxyshard\/shardx-ui-kit$/ }, () => ({ path: fileURLToPath(import.meta.resolve("@proxyshard/shardx-ui-kit")) }));
    builder.onResolve({ filter: /^@tauri-apps\// }, (args) => ({ path: args.path, namespace: "native-test" }));
    builder.onLoad({ filter: /.*/, namespace: "native-test" }, () => ({ contents: `export const invoke = (...args) => globalThis.__workspaceInvoke(...args); export const listen = (...args) => globalThis.__workspaceListen(...args); export const open = async () => null; export const save = async () => null; export const openPath = async () => {}; export const openUrl = async () => {};`, loader: "js" }));
  } }],
});
const modulePath = join(directory, "workspace.mjs");
await writeFile(modulePath, result.outputFiles[0].text);
const { WorkspacePage, NativeBrowserPane, useWorkspace, AppShell, ThemeProvider, useProfile, useNav, useLang, FirstRunGate } = await import(pathToFileURL(modulePath).href);
const realStartProcessPolling = useProfile.getState().startProcessPolling;
function Frame() {
  const { layout, focused } = useWorkspace();
  return React.createElement(ThemeProvider, null, React.createElement(AppShell, { navigationHidden: focused || !layout.navigation, focused, headerHidden: !layout.header }, React.createElement(WorkspacePage)));
}
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const pending = new Map();
const profileGetCalls = [];
const raw = (id) => ({ name: id, notes: id === "Alpha" ? "Keep this account isolated." : "", _meta: { id }, navigator: { user_agent: `${id}-agent` } });
const profiles = ["Alpha", "Beta"].map((id) => ({ id, name: id, notes: id === "Alpha" ? "Keep this account isolated." : "", tags: [], folder: "", proxy_id: null, pinned: false, extensions: [] }));
globalThis.__workspaceInvoke = async (command, args) => {
  if (command === "profile_accounts_get" || command === "profile_accounts_list") return [];
  if (command === "profile_accounts_validate" || command === "profile_accounts_save") return null;
  if (command === "profile_get") { profileGetCalls.push(args.id); const request = deferred(); pending.set(args.id, request); return request.promise; }
  if (command === "workspace_info") return { config_root: "/preview/config", data_root: "/preview/data", runtime_root: "/preview/runtime", api_port: 40326, view_transport: "engine_native_abi_pending", single_window: { available: false, transport: "engine_native_abi_pending", engine_version: "158.0.8127.36", engine_build: "4", reason: "fixed engine native view ABI pending" } };
  if (command === "host_screen") return [1280, 800];
  if (command === "gpu_compat_report") return [];
  if (command === "extension_list") return [];
  throw new Error(`Unexpected IPC: ${command}`);
};
const host = document.getElementById("root");
const root = createRoot(host);
const click = async (element) => { assert.ok(element, "click target exists"); await act(async () => element.click()); };
const button = (text) => [...host.querySelectorAll("button")].find((el) => el.textContent === text);
const quickSwitch = () => host.querySelector('button[aria-label="Quick account switch"]');
const chooseAccount = async id => {
  await click(quickSwitch());
  await click(host.querySelector('.ws-switch-groups [data-folder="all"]'));
  await click(host.querySelector(`.ws-switch-accounts [data-account-id="${id}"]`));
};
const select = (label) => host.querySelector(`select[aria-label="${label}"]`);

test("pinned installed engine opens the workbench without installing a missing fingerprint library", async () => {
  const gateHost = document.createElement("div");
  document.body.append(gateHost);
  const gateRoot = createRoot(gateHost);
  const previous = globalThis.__workspaceInvoke;
  const calls = [];
  window.__TAURI_INTERNALS__ = {};
  globalThis.__workspaceInvoke = async command => {
    calls.push(command);
    if (command === "license_status") return { can_launch: true };
    if (command === "runtime_status") return {
      installed: true, fingerprints_installed: false, update_available: false,
      spec: { browser: { key: "macos-arm64", label: "test" } },
      engine_lock: { binary_path: "/bundle/engine", locked_files: 351 },
    };
    throw new Error(`Unexpected installer invocation: ${command}`);
  };
  try {
    await act(async () => gateRoot.render(React.createElement(FirstRunGate, null, "workbench-ready")));
    assert.equal(gateHost.textContent, "workbench-ready");
    assert.deepEqual(calls, ["license_status", "runtime_status"]);
  } finally {
    await act(async () => gateRoot.unmount());
    gateHost.remove();
    globalThis.__workspaceInvoke = previous;
    delete window.__TAURI_INTERNALS__;
  }
});

test("real workspace switches accounts, rejects stale details and restores hidden panels", async () => {
  useLang.getState().setLang("en");
  useProfile.setState({ profiles, proxies: [], fingerprints: [], status: "ready", init: async () => {}, startProcessPolling: () => () => {} });
  await act(async () => root.render(React.createElement(Frame)));
  assert.equal(useWorkspace.getState().focused, true, "fresh workspaces default to focus mode");
  assert.ok(host.querySelector(".ws-accounts"), "focus defaults to showing accounts");
  assert.equal(host.querySelector(".ws-bottom-bar"), null, "focus hides the status strip");
  assert.equal(host.querySelector(".ws-actions"), null, "default compact layout also hides the entire start/stop/pin/move toolbar");
  assert.equal(host.querySelector(".app-shell-header"), null, "focus hides the shared toolbar");
  assert.equal(host.querySelector(".ws-accounts .ws-pane-heading"), null, "focus account pane has no redundant top heading");
  assert.equal(host.querySelectorAll(".ws-service-rail-slot .ws-site-service-rail [data-shortcut-id]").length, 6,
    "website shortcuts remain in the rail even when the selected account has no native browser pane");
  assert.equal(host.querySelectorAll(".ws-service-rail-slot .ws-site-add-shortcut").length, 1,
    "the add-shortcut action remains available beside the removable social sites");
  const regionControl = label => [...host.querySelectorAll(".ws-layout-menu label")]
    .find(element => element.textContent === label)?.querySelector("input");
  await click(regionControl("Header"));
  assert.equal(useWorkspace.getState().focused, false, "an explicit layout choice takes effect on its first click");
  assert.ok(host.querySelector(".ws-actions"), "enabling the toolbar immediately renders its actions");
  await click(regionControl("Header"));
  assert.equal(host.querySelector(".ws-actions"), null);
  await act(async () => {
    useWorkspace.getState().updateLayout({ header: true, footer: true, inspector: true });
    useWorkspace.getState().setFocused(true);
  });
  assert.equal(regionControl("Header").checked, false, "switches describe effective visibility while focused");
  assert.equal(regionControl("Footer").checked, false);
  await click(regionControl("Footer"));
  assert.ok(host.querySelector(".ws-bottom-bar"), "the first click enables the bottom account and theme controls");
  assert.equal(host.querySelector(".ws-actions"), null, "enabling one region does not restore other hidden regions");
  assert.equal(useWorkspace.getState().layout.inspector, false);
  await click(regionControl("Footer"));
  assert.equal(host.querySelector(".ws-bottom-bar"), null);
  await act(async () => useWorkspace.getState().setFocused(true));
  await click(host.querySelector(".ws-footer-restore"));
  await act(async () => useWorkspace.getState().updateLayout({ header: true }));
  assert.equal(host.querySelector(".ws-stage-header"), null, "removed workspace title strip never returns");
  assert.equal(host.querySelector(".ws-eyebrow"), null, "compact toolbar omits its redundant eyebrow");
  assert.ok(host.querySelector(".ws-rail-controls .ws-management-trigger"), "management is fixed in the left rail, not the footer");
  assert.equal(host.querySelector(".ws-management-trigger").textContent, "", "management uses an accessible icon without visible text");
  assert.equal(host.querySelector(".ws-layout-control summary").getAttribute("aria-label"), "Layout");
  assert.equal(host.querySelector(".ws-layout-control summary").textContent, "", "layout is an icon-only persistent control");
  assert.equal(host.querySelector("h2").textContent, "Alpha");
  assert.equal(host.querySelector(".ws-profile-note")?.textContent.includes("Keep this account isolated."), true);
  assert.equal(host.querySelector(".ws-account-note")?.textContent, "Keep this account isolated.");
  assert.ok(host.querySelector(".ws-toolbar"), "workspace uses the shared shell toolbar");
  assert.equal(host.querySelector(".ws-header"), null, "legacy workspace header is not rendered");
  assert.equal(host.querySelector(".ws-primary").disabled, true);
  assert.ok(host.querySelector(".ws-fallback"), "independent launch remains visibly secondary");
  assert.ok(button("Fallback: independent window"));
  await act(async () => useWorkspace.getState().updateLayout({ header: false }));
  assert.equal(host.querySelector(".app-shell-header"), null, "top switch hides the whole shared breadcrumb/license row");
  assert.equal(host.querySelector(".ws-content-heading"), null, "top switch hides the entire account/settings heading");
  assert.ok(button("Edit"), "account editor remains reachable in the sidebar");
  assert.equal(host.querySelectorAll(".ws-focus-toggle").length, 0);
  assert.ok(host.querySelector(".ws-workspace-rail .ws-home-toggle"), "one top home button integrates focus and account visibility");
  await act(async () => useWorkspace.getState().updateLayout({ footer: false }));
  assert.equal(host.querySelector(".ws-bottom-bar"), null, "bottom switch hides both controls and process status");
  assert.equal(host.querySelector(".ws-command-bar"), null, "no hidden-footer dock remains");
  assert.ok(host.querySelector(".ws-footer-restore"), "independent left-rail button restores the entire footer");
  assert.ok(host.querySelector(".ws-rail-controls .ws-layout-control"), "footer toggle does not remove layout access");
  assert.ok(host.querySelector(".ws-rail-controls .ws-management-trigger"), "footer toggle does not remove management access");
  await act(async () => useWorkspace.getState().updateLayout({ footer: true }));
  await act(async () => useWorkspace.getState().updateLayout({ header: true }));
  const navigationSwitch = host.querySelector(".ws-layout-menu input");
  await click(navigationSwitch);
  assert.equal(useWorkspace.getState().layout.navigation, false);
  assert.equal(useWorkspace.getState().layout.accounts, false);
  assert.equal(host.querySelector(".ws-accounts"), null, "management navigation off collapses profiles");
  assert.equal(host.querySelector(".ws-service-rail-slot").hidden, false, "social websites remain visible independently of management navigation");
  assert.ok(host.querySelector(".ws-site-service-rail button"), "social website controls remain mounted");
  await click(host.querySelector(".ws-account-toggle"));
  assert.equal(useWorkspace.getState().layout.navigation, true, "home reopens management navigation together with profiles");
  assert.ok(host.querySelector(".ws-accounts"));
  assert.ok(quickSwitch());
  await chooseAccount("Beta");
  await act(async () => { pending.get("Beta").resolve(raw("Beta")); });
  await act(async () => { pending.get("Alpha").resolve(raw("Alpha")); });
  assert.equal(host.querySelector("h2").textContent, "Beta");
  assert.ok(host.textContent.includes("Beta-agent"));
  assert.ok(!host.textContent.includes("Alpha-agent"));
  await chooseAccount("Alpha");
  await act(async () => { pending.get("Alpha").resolve(raw("Alpha")); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  assert.equal(host.querySelector("h2").textContent, "Alpha");
  assert.ok(host.textContent.includes("Alpha-agent"));
  const fetchedProfiles = profileGetCalls.length;
  await chooseAccount("Beta");
  await chooseAccount("Alpha");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  assert.equal(profileGetCalls.length, fetchedProfiles, "switching between recently loaded accounts skips repeat detail IPC");
  await chooseAccount("Beta");
  const accountPane = () => host.querySelector(".ws-accounts");
  const accountToggle = () => host.querySelector(".ws-account-toggle");
  assert.equal(accountToggle().getAttribute("aria-controls"), accountPane().id);
  assert.equal(accountToggle().getAttribute("aria-expanded"), "true");
  assert.equal(host.querySelector(".ws-body").firstElementChild.className, "ws-workspace-rail");
  assert.equal(host.querySelector(".app-sidebar"), null, "workspace integrates management into one website rail");
  await click(host.querySelector(".ws-management-trigger"));
  assert.ok(host.querySelector(".ws-management-dialog[open]"), "management opens from the shared website rail");
  assert.equal(host.querySelectorAll(".ws-management-dialog .app-nav-item").length, 9);
  await click(host.querySelector(".ws-management-heading button"));
  assert.equal(host.querySelector(".ws-management-dialog[open]"), null);
  await click(accountToggle());
  assert.equal(accountPane(), null);
  assert.equal(accountToggle().getAttribute("aria-expanded"), "false");
  assert.equal(host.querySelectorAll(".ws-account-toggle").length, 1, "one highlighted bottom control reopens the account list");
  await click(accountToggle());
  assert.ok(accountPane(), "the account list can be reopened without restoring the whole layout");
  await click(accountToggle());
  assert.equal(accountPane(), null);
  assert.equal(useWorkspace.getState().focused, true, "collapse enters focus through home");
  assert.equal(host.querySelector(".app-navigation"), null);
  assert.equal(quickSwitch(), null, "focus hides the entire bottom dock");
  assert.ok(accountToggle(), "the fixed account toggle remains present in focus mode");
  await click(accountToggle());
  assert.ok(accountPane(), "focus mode can reopen the account panel directly");
  assert.equal(useWorkspace.getState().focused, false, "home returns to accounts and management");
  await click(accountToggle());
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  assert.ok(host.querySelector(".ws-management-trigger"));
  assert.equal(accountPane(), null, "focus exit preserves previously hidden panel");
  await click(host.querySelector(".ws-management-trigger"));
  await click(host.querySelector('nav button[title="Proxies"]'));
  assert.equal(useNav.getState().section, "proxies");
  const saved = JSON.parse(localStorage.getItem("niuniu.single-window.layout.v1"));
  assert.equal(saved.accounts, false);
  assert.equal(saved.activeId, undefined);
  await act(async () => root.unmount());
});

test("full environment dialog reuses the existing editor and account binding", async () => {
  const nextRoot = createRoot(host);
  useWorkspace.setState({ activeId: null });
  useProfile.getState().cancelEdit();
  await act(async () => nextRoot.render(React.createElement(Frame)));
  await act(async () => { pending.get("Alpha").resolve(raw("Alpha")); });
  const trigger = button("Full environment settings");
  trigger.focus();
  await click(trigger);
  assert.ok(host.querySelector("dialog[open]"), "editor opens while the stored configuration is loading");
  assert.equal(quickSwitch().disabled, true, "a pending edit cannot race an account switch");
  await act(async () => { pending.get("Alpha").resolve({ ...raw("Alpha"), _meta: { id: "Alpha", extensions: ["existing-tool"], proxy_id: "original-proxy" } }); });
  const dialog = host.querySelector("dialog[open]");
  assert.ok(dialog, "editor opens in the same document");
  assert.equal(useProfile.getState().draft.proxy_id, "original-proxy");
  assert.deepEqual(useProfile.getState().draft.extensions, ["existing-tool"]);
  assert.ok(dialog.querySelector("input"), "original editor inputs render");
  assert.equal(quickSwitch().disabled, true);
  await act(async () => { useProfile.getState().cancelEdit(); });
  assert.equal(host.querySelector("dialog"), null);
  assert.equal(document.activeElement, trigger);
  await act(async () => nextRoot.unmount());
});

test("native browser controls bind real view identifiers, hide behind dialogs and release their viewport", async () => {
  const calls = [];
  const previous = globalThis.__workspaceInvoke;
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; } observe() { this.callback(); } disconnect() {} };
  globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  const rectangle = HTMLElement.prototype.getBoundingClientRect;
  let viewportReads = 0;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("ws-native-viewport")) viewportReads++;
    return this.classList.contains("ws-native-viewport")
      ? { x: 100, y: 120, width: 800, height: 500, top: 120, left: 100, right: 900, bottom: 620 }
      : rectangle.call(this);
  };
  globalThis.__workspaceInvoke = async (command, args) => {
    calls.push({ command, args });
    if (command === "workspace_native_state") return {
      activeId: "Alpha", sources: [{ profileId: "Alpha", viewId: "view-a", session: "session-a", ready: true, targetId: "target-a" }],
      tabs: [{ id: "target-a", title: "Native page", url: "https://example.test/" }],
    };
    if (command === "workspace_native_tools") return { bookmarked: args.action === "bookmark", zoom: 1,
      extensions: [{ id: "abcdefghijklmnopabcdefghijklmnop", name: "Real action extension", enabled: true, hasAction: true, optionsUrl: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html" }] };
    if (command === "workspace_native_action" || command === "workspace_native_bounds") return null;
    throw new Error(`Unexpected native pane IPC: ${command}`);
  };
  const nativeRoot = createRoot(host);
  try {
    await act(async () => { nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "Alpha", suspended: false })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.ok(calls.some(call => call.command === "workspace_native_bounds" && call.args.visible && call.args.width === 800));
    assert.equal(host.querySelector("canvas, iframe, webview"), null, "the renderer only owns native view controls, not mirrored page pixels");
    assert.equal(host.querySelector(".ws-native-tabs"), null, "fresh profiles default to content only");
    assert.equal(host.querySelector(".ws-browser-tools"), null, "tools stay hidden by default");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.ok(!calls.some(call => call.command === "workspace_native_action" && call.args.action === "navigate"),
      "ordinary pages are never redirected by the launcher");
    const status = document.createElement("span");
    const statusRail = document.createElement("aside");
    statusRail.className = "ws-accounts";
    statusRail.append(status);
    host.append(statusRail);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    const beforeStatusUpdates = viewportReads;
    for (let index = 0; index < 12; index++) {
      await act(async () => {
        status.textContent = `Updated ${index}`;
        status.className = `status-${index}`;
        status.style.color = index % 2 ? "red" : "blue";
        await new Promise(resolve => setTimeout(resolve, 4));
      });
    }
    console.info(`unrelated status updates: 12; viewport layout reads: ${viewportReads - beforeStatusUpdates}`);
    assert.equal(viewportReads, beforeStatusUpdates, "unrelated status text/style updates must not rescan native geometry");
    statusRail.remove();
    await click(host.querySelector('[aria-label="Full browser"]'));
    assert.ok(host.querySelector(".ws-native-tabs"));
    await click(host.querySelector('[aria-label="New tab"]'));
    assert.ok(calls.some(call => call.command === "workspace_native_action" && call.args.action === "newTab"
      && call.args.url === "https://www.google.com/"
      && call.args.binding.profileId === "Alpha" && call.args.binding.viewId === "view-a" && call.args.binding.session === "session-a"));
    assert.ok(calls.filter(call => call.command === "workspace_native_bounds").every(call =>
      call.args.binding.profileId === "Alpha" && call.args.binding.session === "session-a"));
    await click(host.querySelector('[aria-label="Browser tools"]'));
    assert.ok(host.querySelector(".ws-browser-tools"));
    assert.ok(host.querySelector('[aria-label="Use extension: Real action extension"]'), "action extensions also have a direct right-rail shortcut");
    await click(button("Browser settings ↗"));
    assert.ok(calls.some(call => call.args?.action === "newTab" && call.args.url === "chrome://settings/" && call.args.binding.profileId === "Alpha"));
    await click(button("☆ Bookmark this page"));
    assert.ok(calls.some(call => call.command === "workspace_native_tools" && call.args.action === "bookmark" && call.args.binding.session === "session-a"));
    await click(button("Use"));
    assert.equal(host.querySelector(".ws-browser-tools"), null);
    assert.ok(calls.some(call => call.args?.action === "extensionAction" && call.args.value === "abcdefghijklmnopabcdefghijklmnop"));
    const retainedViewport = host.querySelector(".ws-native-viewport");
    const zeroBoundsBefore = calls.filter(call => call.command === "workspace_native_bounds" && call.args.width === 0).length;
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "Alpha", suspended: true, foreground: false })));
    const backgroundPollCount = calls.filter(call => call.command === "workspace_native_state").length;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_state").length, backgroundPollCount, "management pages pause hidden browser polling");
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false, "management content is not covered by the retained native surface");
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "Alpha", suspended: false, foreground: true })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds" && call.args.width === 0).length, zeroBoundsBefore, "menu/foreground transitions retain native geometry without hide-zero-show flicker");
    assert.equal(host.querySelector(".ws-native-viewport"), retainedViewport, "returning to the workspace preserves its native viewport node");
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, true);
    const dock = document.createElement("div");
    dock.className = "ws-dock";
    const layoutDetails = document.createElement("details");
    layoutDetails.className = "ws-layout-control";
    layoutDetails.open = true;
    layoutDetails.innerHTML = "<summary>Layout</summary><button>Hide inspector</button>";
    dock.append(layoutDetails);
    host.append(dock);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false,
      "the native surface yields while a disclosure/layout menu is open");
    dock.remove();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, true,
      "the native surface returns after the disclosure closes");
    const preview = deferred();
    const responsiveInvoke = globalThis.__workspaceInvoke;
    globalThis.__workspaceInvoke = (command, args) =>
      command === "workspace_native_tools" && args.action === "preview"
        ? preview.promise : responsiveInvoke(command, args);
    const slowDialog = document.createElement("dialog");
    document.body.append(slowDialog);
    slowDialog.showModal();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false,
      "menus must become usable within 350ms even if the page screenshot never responds");
    if (process.env.NIUNIU_TEST_OS === "Windows") {
      assert.equal(calls.filter(call => call.command === "workspace_native_tools" && call.args.action === "preview").length, 0,
        "Windows menus never request a synchronous GPU screenshot");
    }
    slowDialog.remove();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, true);
    await act(async () => { preview.resolve("data:image/jpeg;base64,late"); });
    assert.equal(host.querySelector(".ws-native-preview"), null, "late screenshots cannot cover the resumed page");
    globalThis.__workspaceInvoke = responsiveInvoke;
    await click(host.querySelector('[aria-label="Page content only"]'));
    assert.equal(host.querySelector(".ws-native-address"), null);
    assert.equal(localStorage.getItem("niuniu.browser.display.Alpha"), "content");
    const shortcutPayload = { session: "session-a", shortcut: "address", shortcutSequence: 4 };
    await emitNative("workspace-native-shortcut", { ...shortcutPayload, session: "expired-session" });
    assert.equal(host.querySelector(".ws-native-address"), null, "events from old browser sessions are ignored");
    const pollsBeforeShortcut = calls.filter(call => call.command === "workspace_native_state").length;
    await emitNative("workspace-native-shortcut", shortcutPayload);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    assert.ok(host.querySelector(".ws-native-address"), "Ctrl+L opens the address field directly from its event");
    assert.equal(document.activeElement, host.querySelector(".ws-native-address input"));
    assert.equal(calls.filter(call => call.command === "workspace_native_state").length, pollsBeforeShortcut,
      "shortcut delivery does not wait for or trigger a full CDP state poll");
    const reloadsBefore = calls.filter(call => call.args?.action === "reload").length;
    const reload = { ...shortcutPayload, shortcut: "reload", shortcutSequence: 5 };
    await emitNative("workspace-native-shortcut", reload);
    await emitNative("workspace-native-shortcut", reload);
    assert.equal(calls.filter(call => call.args?.action === "reload").length, reloadsBefore + 1,
      "duplicate event and polling sequences perform an action only once");
    const dialog = document.createElement("dialog"); document.body.append(dialog); dialog.showModal();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false);
    dialog.remove();
    await act(async () => { nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "Beta", suspended: false })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false, "an Alpha view must not remain visible for Beta");
  } finally {
    await act(async () => nativeRoot.unmount());
    assert.equal(nativeListeners.get("workspace-native-shortcut")?.size ?? 0, 0, "native shortcut subscriptions are released");
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false);
    HTMLElement.prototype.getBoundingClientRect = rectangle;
    globalThis.__workspaceInvoke = previous;
  }
});

test("eight rapid account switches show cached tabs without waiting for old CDP replies", async () => {
  const previous = globalThis.__workspaceInvoke;
  const calls = [];
  const pending = [];
  let selected = "P0";
  const snapshot = id => ({
    activeId: id, sources: [{ profileId: id, viewId: `view-${id}`, session: `session-${id}`, ready: true, targetId: `tab-${id}` }],
    tabs: [{ id: `tab-${id}`, title: id, url: `https://${id.toLowerCase()}.test/` }],
  });
  globalThis.__workspaceInvoke = (command, args) => {
    calls.push({ command, args });
    if (command === "workspace_native_state") {
      if (args?.cached) return Promise.resolve(snapshot(selected));
      const request = deferred();
      pending.push({ ...request, id: selected });
      return request.promise;
    }
    if (command === "workspace_native_tools") return Promise.resolve({ extensions: [], zoom: 1, bookmarked: false });
    if (command === "workspace_native_bounds" || command === "workspace_native_action") return Promise.resolve(null);
    throw Error(command);
  };
  const nativeRoot = createRoot(host);
  try {
    for (let index = 0; index < 8; index++) {
      selected = `P${index}`;
      localStorage.setItem(`niuniu.browser.display.${selected}`, "full");
      await act(async () => { nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: selected, suspended: false })); });
      assert.equal(host.querySelector(".ws-native-address input")?.value, `https://${selected.toLowerCase()}.test/`,
        "cached binding and address are visible before the CDP poll finishes");
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 110)); });
    }
    const activations = calls.filter(call => call.command === "workspace_native_action" && call.args.action === "activateProfile").length;
    assert.equal(activations, 8);
    assert.equal(calls.filter(call => call.command === "workspace_native_state" && call.args?.cached).length, 8 + activations,
      "only initial display and completed activation read cached state");
    assert.equal(pending.length, 8);
    assert.equal(calls.filter(call => call.command === "workspace_native_tools" && call.args.action === "state").length, 0,
      "rapid account changes coalesce passive extension state requests");
    await act(async () => { for (const request of pending) request.resolve(snapshot(request.id)); });
    assert.equal(host.querySelector(".ws-native-address input")?.value, "https://p7.test/",
      "late replies from seven old accounts cannot replace the final account");
    console.info("rapid switches: 8; stale replies discarded: 7; blocked CDP replies: 8; passive tools: 0");
  } finally {
    await act(async () => nativeRoot.unmount());
    globalThis.__workspaceInvoke = previous;
  }
});

test("page latency displays real samples and rejects delayed results from a previous account", async () => {
  const previous = globalThis.__workspaceInvoke;
  const requests = [];
  let selected = "Alpha";
  globalThis.__workspaceInvoke = async (command, args) => {
    if (command === "workspace_native_state") return {
      activeId: selected, sources: [{ profileId: selected, viewId: `view-${selected}`, session: `session-${selected}`, ready: true, targetId: `tab-${selected}` }],
      tabs: [{ id: `tab-${selected}`, title: selected, url: `https://${selected.toLowerCase()}.test/` }],
    };
    if (command === "workspace_native_tools" && args.action === "latency") {
      const request = deferred();
      requests.push({ ...request, args });
      return request.promise;
    }
    if (command === "workspace_native_tools") return { extensions: [], zoom: 1, bookmarked: false };
    if (command === "workspace_native_action" || command === "workspace_native_bounds") return null;
    throw Error(command);
  };
  const nativeRoot = createRoot(host);
  const pause = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  try {
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: selected, suspended: false })));
    await pause();
    assert.equal(requests.length, 1);
    assert.equal(host.querySelector(".ws-page-latency").textContent.includes("— ms"), true);
    const first = requests[0];
    assert.deepEqual(JSON.parse(first.args.value), { targetId: "tab-Alpha", url: "https://alpha.test/" });
    selected = "Beta";
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: selected, suspended: false })));
    await pause();
    await act(async () => first.resolve({ url: "https://alpha.test/", status: "ok", ms: 999 }));
    assert.equal(host.querySelector(".ws-page-latency").textContent.includes("999"), false, "previous-account probe is ignored");
    const second = requests.at(-1);
    await act(async () => second.resolve({ url: "https://beta.test/", status: "ok", ms: 73, measuredAt: Date.now() }));
    assert.equal(host.querySelector(".ws-page-latency").textContent.includes("73 ms"), true);
    assert.equal(host.querySelector(".ws-page-domain").textContent, "beta.test");
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: selected, suspended: true, foreground: false })));
    assert.equal(host.querySelector(".ws-page-latency").textContent.includes("73 ms"), false, "hidden profiles do not advertise old measurements");
    const count = requests.length;
    await pause();
    assert.equal(requests.length, count, "background probe loop is stopped");
  } finally {
    await act(async () => nativeRoot.unmount());
    globalThis.__workspaceInvoke = previous;
  }
});

test("a stale native pane never fights an externally activated profile on each poll", async () => {
  const previous = globalThis.__workspaceInvoke;
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  const activations = [];
  let activeId = "Alpha";
  const sources = ["Alpha", "Beta"].map(profileId => ({
    profileId, viewId: `view-${profileId}`, session: `session-${profileId}`, ready: true, targetId: `tab-${profileId}`,
  }));
  globalThis.__workspaceInvoke = async (command, args) => {
    if (command === "workspace_native_state") return { activeId, sources, tabs: [] };
    if (command === "workspace_native_action") { activations.push(args.binding.profileId); return null; }
    if (command === "workspace_native_bounds") return null;
    throw new Error(`Unexpected native pane IPC: ${command}`);
  };
  const testHost = document.createElement("div");
  document.body.append(testHost);
  const nativeRoot = createRoot(testHost);
  try {
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "Alpha", suspended: false })));
    assert.ok(activations.length <= 1);
    const initialActivations = [...activations];
    activeId = "Beta";
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
    assert.deepEqual(activations, initialActivations, "old pane must not reactivate Alpha after an external switch to Beta");
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "Beta", suspended: false })));
    assert.deepEqual(activations, [...initialActivations, "Beta"], "new selected binding activates exactly once");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
    assert.deepEqual(activations, [...initialActivations, "Beta"]);
  } finally {
    await act(async () => nativeRoot.unmount());
    testHost.remove();
    globalThis.__workspaceInvoke = previous;
  }
});

test("single-window first page chooses websites, validates custom URLs, reuses tabs and preserves Google new tabs", async () => {
  const previous = globalThis.__workspaceInvoke;
  const calls = [];
  let activeTarget = "start";
  const tabs = [{ id: "start", title: "about:blank", url: "about:blank#niuniu-start" }];
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; } observe() { this.callback(); } disconnect() {} };
  globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  localStorage.removeItem("niuniu.browser.display.Alpha");
  const nativeState = () => ({
    activeId: "Alpha",
    sources: [{ profileId: "Alpha", viewId: "view-a", session: "session-a", ready: true, targetId: activeTarget }],
    tabs: tabs.map(tab => ({ ...tab })),
  });
  globalThis.__workspaceInvoke = async (command, args) => {
    calls.push({ command, args });
    if (command === "workspace_native_state") return nativeState();
    if (command === "workspace_native_bounds") return null;
    if (command === "workspace_native_tools") return { bookmarked: false, zoom: 1, extensions: [] };
    if (command === "workspace_native_action") {
      if (args.action === "navigate") Object.assign(tabs.find(tab => tab.id === args.targetId), { url: args.url });
      if (args.action === "activateTab") activeTarget = args.targetId;
      if (args.action === "newTab") {
        activeTarget = `tab-${tabs.length}`;
        tabs.push({ id: activeTarget, title: "New website", url: args.url });
      }
      return null;
    }
    throw new Error(`Unexpected website IPC: ${command}`);
  };
  const nativeRoot = createRoot(host);
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  const home = async () => { await click(host.querySelector('[aria-label="Website home"]')); await settle(); };
  const enterUrl = async value => {
    const field = host.querySelector(".ws-site-search input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => field.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await settle();
  };
  try {
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "Alpha", suspended: false })));
    await settle();
    assert.ok(host.querySelector(".ws-site-picker"));
    assert.equal(host.querySelectorAll(".ws-site-grid button").length, 6);
    assert.ok(host.querySelector(".ws-site-card-whatsapp"));
    assert.equal(host.querySelector(".ws-native-address"), null);
    assert.equal(calls.filter(call => call.command === "workspace_native_bounds").at(-1).args.visible, false,
      "native surface yields to the website picker");
    assert.ok(!calls.some(call => call.args?.action === "navigate"), "the first page waits for a website choice");
    await click(host.querySelector(".ws-site-card-whatsapp"));
    await settle();
    assert.equal(tabs.find(tab => tab.id === "start").url, "https://web.whatsapp.com/");
    assert.equal(host.querySelector(".ws-site-picker"), null);
    assert.ok(host.querySelector(".ws-site-service-rail"), "website shortcuts remain available on real pages");
    await home();
    const countBeforeInvalid = calls.filter(call => call.args?.action === "navigate").length;
    await enterUrl("javascript:alert(1)");
    assert.ok(host.querySelector('[role="alert"]'));
    assert.equal(calls.filter(call => call.args?.action === "navigate").length, countBeforeInvalid);
    await enterUrl("example.com/path?q=hello");
    assert.equal(tabs.find(tab => tab.id === activeTarget).url, "https://example.com/path?q=hello");
    assert.equal(host.querySelector(".ws-site-picker"), null);
    const tabCount = tabs.length;
    await click(host.querySelector('.ws-site-service-rail [aria-label="WhatsApp Web"]'));
    assert.equal(activeTarget, "start");
    assert.equal(tabs.length, tabCount, "the website rail activates an existing tab instead of duplicating it");
    await home();
    await click(host.querySelector('[aria-label="Full browser"]'));
    assert.equal(host.querySelector(".ws-native-address input").value, "", "internal startup URL is not shown as a webpage");
    assert.ok(host.querySelector('[role="tab"][aria-selected="true"]').textContent.includes("Website home"));
    await click(host.querySelector('[aria-label="New tab"]'));
    assert.equal(tabs.find(tab => tab.id === activeTarget).url, "https://www.google.com/");
    assert.equal(host.querySelector(".ws-site-picker"), null, "new tabs stay separate from the launch page");
    assert.ok(calls.filter(call => call.command === "workspace_native_action").every(call =>
      call.args.binding.profileId === "Alpha" && call.args.binding.session === "session-a"));
  } finally {
    await act(async () => nativeRoot.unmount());
    globalThis.__workspaceInvoke = previous;
  }
});

test("authenticated process counts update background account badges, survive switching and clear on zero or exit", async () => {
  const previousInvoke = globalThis.__workspaceInvoke;
  const previousInterval = globalThis.setInterval;
  const previousClear = globalThis.clearInterval;
  const intervals = new Map();
  let timerId = 0;
  let poll;
  let requested = 0;
  let reloaded = 0;
  const polls = [];
  globalThis.setInterval = (callback) => { intervals.set(++timerId, callback); return timerId; };
  globalThis.clearInterval = id => intervals.delete(id);
  globalThis.__workspaceInvoke = async (command, args) => {
    if (command === "process_list") { requested++; const pending = deferred(); polls.push(pending); return pending.promise; }
    if (command === "profile_get") return raw(args.id);
    return previousInvoke(command, args);
  };
  const testHost = document.createElement("div");
  document.body.append(testHost);
  const testRoot = createRoot(testHost);
  const row = id => [...testHost.querySelectorAll(".ws-account")].find(el => el.querySelector("strong").textContent === id);
  const badge = id => row(id)?.querySelector(".ws-unread-badge");
  const running = (id, unread_count) => ({ profile_id: id, pid: id === "Alpha" ? 10 : 11, uptime_ms: 1000, upstream_proxy: false, unread_count });
  const resolve = async list => { await act(async () => polls.shift().resolve(list)); };
  try {
    useLang.getState().setLang("en");
    useWorkspace.setState({ activeId: "Alpha", focused: false, layout: { ...useWorkspace.getState().layout, accounts: true } });
    useProfile.setState({
      profiles, running: {}, unreadCounts: {}, filters: { ...useProfile.getState().filters, status: "all" },
      search: "", folder: "all", init: async () => {}, startProcessPolling: () => () => {},
      reload: async () => { reloaded++; },
    });
    await act(async () => testRoot.render(React.createElement(Frame)));
    assert.equal(badge("Alpha"), null);
    await act(async () => { poll = realStartProcessPolling(); });
    const tick = [...intervals.values()].at(-1);
    await tick();
    assert.equal(requested, 1, "a slow poll never overlaps a newer request");
    await resolve([running("Alpha", 7), running("Beta", 125)]);
    assert.equal(badge("Alpha").textContent, "7");
    assert.equal(badge("Beta").textContent, "99+");
    assert.equal(badge("Beta").getAttribute("aria-label"), "125 unread messages");
    await click(testHost.querySelector('.ws-switch-trigger'));
    assert.equal(testHost.querySelector('[data-account-id="Beta"] .ws-unread-badge').getAttribute("aria-label"), "125 unread messages");
    await click(testHost.querySelector('.ws-switch-heading button'));
    await click(row("Beta"));
    assert.equal(badge("Alpha").textContent, "7", "switching never marks messages as read");
    assert.equal(badge("Beta").textContent, "99+");
    tick();
    await resolve([running("Alpha", 9999), running("Beta", 0)]);
    assert.equal(badge("Alpha").getAttribute("aria-label"), "9999 unread messages", "inactive account keeps updating");
    assert.equal(badge("Beta"), null);
    assert.equal(testHost.querySelector('.ws-switch-trigger .ws-unread-badge')?.textContent, "99+", "closed switcher must show background Alpha unread while Beta has zero");
    assert.equal(testHost.querySelector('.ws-home-toggle .ws-unread-badge')?.textContent, "99+", "collapsed account rail must keep background unread visible");
    await act(async () => useWorkspace.getState().setFocused(true));
    assert.equal(testHost.querySelector('.ws-home-toggle .ws-unread-badge')?.textContent, "99+", "focus mode must not hide incoming account alerts");
    await act(async () => useWorkspace.getState().setFocused(false));

    await act(async () => useLang.getState().setLang("zh"));
    assert.equal(badge("Alpha").getAttribute("aria-label"), "9999 条未读消息");
    tick();
    await resolve([running("Beta", 2)]);
    assert.equal(badge("Alpha"), null, "exited session cannot leave an unread badge");
    assert.deepEqual(useProfile.getState().unreadCounts, { Beta: 2 });
    assert.equal(reloaded, 1);
    tick();
    await resolve([running("Alpha", -1), running("Beta", 10000)]);
    assert.deepEqual(useProfile.getState().unreadCounts, {});
    tick();
    await resolve([running("Alpha", 1.5), running("Beta", undefined)]);
    assert.deepEqual(useProfile.getState().unreadCounts, {}, "old backends and malformed counts remain compatible");
    tick();
    poll();
    await resolve([running("Alpha", 8)]);
    assert.deepEqual(useProfile.getState().unreadCounts, {}, "late IPC after unmount must not resurrect counts");
    assert.equal(intervals.size, 0);
  } finally {
    poll?.();
    await act(async () => testRoot.unmount());
    testHost.remove();
    globalThis.setInterval = previousInterval;
    globalThis.clearInterval = previousClear;
    globalThis.__workspaceInvoke = previousInvoke;
    useLang.getState().setLang("en");
  }
});


test("account search, folder and process segments compose without inheriting hidden management filters", async () => {
  const priorInvoke = globalThis.__workspaceInvoke;
  globalThis.__workspaceInvoke = async (command, args) => command === "profile_get" ? raw(args.id) : priorInvoke(command, args);
  const testHost = document.createElement("div"); document.body.append(testHost);
  const testRoot = createRoot(testHost);
  const rows = () => [...testHost.querySelectorAll(".ws-account strong")].map(el => el.textContent);
  const input = async value => act(async () => {
    const field = testHost.querySelector(".ws-account-search input");
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const segment = value => testHost.querySelectorAll(".ws-account-status button")[value];
  const folder = async (label, value) => {
    await click(testHost.querySelector(".ws-account-folder button[aria-haspopup='listbox']"));
    const option = [...document.querySelectorAll("[role=listbox] button")].find(item => item.textContent.includes(label));
    assert.ok(option, `folder option ${label} exists in the portal menu`);
    await click(option);
    assert.equal(testHost.querySelector(".ws-account-folder button[aria-haspopup='listbox']").getAttribute("aria-expanded"), "false");
    assert.equal(value, label === "All folders" ? "all" : label === "Unfiled" ? "folder:" : `folder:${label}`);
  };
  try {
    useLang.getState().setLang("en");
    useWorkspace.setState({ activeId: "Alpha", focused: false, layout: { ...useWorkspace.getState().layout, accounts: true } });
    useProfile.setState({
      profiles: [{ ...profiles[0], folder: "Sales", tags: ["support"] }, profiles[1]],
      running: { Alpha: Date.now() }, search: "unrelated", folder: "unrelated", filters: { ...useProfile.getState().filters, status: "idle", tag: "invisible" },
      init: async () => {}, startProcessPolling: () => () => {},
    });
    await act(async () => testRoot.render(React.createElement(Frame)));
    assert.deepEqual(rows(), ["Alpha", "Beta"], "hidden table filters do not hide workspace accounts");
    await input("SUPPORT"); assert.deepEqual(rows(), ["Alpha"], "tag search is case insensitive");
    await click(segment(2)); assert.deepEqual(rows(), [], "stopped segment composes with search");
    await click(testHost.querySelector(".ws-account-empty button")); assert.deepEqual(rows(), ["Alpha", "Beta"]);
    await folder("Sales", "folder:Sales"); assert.deepEqual(rows(), ["Alpha"]);
    await click(segment(1)); assert.deepEqual(rows(), ["Alpha"]);
    await folder("Unfiled", "folder:"); assert.deepEqual(rows(), [], "unfiled is a real folder choice");
    await click(segment(0)); assert.deepEqual(rows(), ["Beta"]);
    await input("missing"); assert.deepEqual(rows(), []);
    await click(testHost.querySelector('[aria-label="Clear search"]')); assert.deepEqual(rows(), ["Beta"]);
    assert.equal(useProfile.getState().search, "unrelated", "workspace controls do not overwrite management filters");
    assert.equal(useProfile.getState().filters.tag, "invisible");
  } finally {
    await act(async () => testRoot.unmount()); testHost.remove();
    globalThis.__workspaceInvoke = priorInvoke;
  }
});

test("new grouped stopped profiles keep website shortcuts and launch the selected profile once", async () => {
  const priorInvoke = globalThis.__workspaceInvoke;
  const previousStore = useProfile.getState();
  const launchReady = deferred();
  const starts = [], actions = [];
  const testHost = document.createElement("div"); document.body.append(testHost);
  const testRoot = createRoot(testHost);
  globalThis.__workspaceInvoke = async (command, args) => {
    if (command === "profile_get") return raw(args.id);
    if (command === "workspace_info") return { single_window: { available: true } };
    if (command === "workspace_native_state") return { sources: [{ profileId: "New", viewId: "view-new", session: "session-new", ready: true }] };
    if (command === "workspace_native_action") { actions.push(args); return null; }
    throw new Error(`Unexpected shortcut IPC: ${command}`);
  };
  try {
    useWorkspace.setState({ activeId: "New", focused: true });
    useProfile.setState({
      profiles: [{ ...profiles[0], id: "New", name: "New", folder: "New group" }],
      running: {}, startBusy: new Set(), init: async () => {}, startProcessPolling: () => () => {},
      startSingleWindow: async profile => { starts.push(profile.id); await launchReady.promise; return true; },
    });
    await act(async () => testRoot.render(React.createElement(Frame)));
    const shortcuts = () => testHost.querySelectorAll(".ws-site-service-rail [data-shortcut-id]");
    assert.equal(shortcuts().length, 6);
    assert.equal(shortcuts()[0].disabled, false);
    await click(shortcuts()[0]);
    await click(shortcuts()[0]);
    assert.deepEqual(starts, ["New"], "pending launch cannot be toggled or duplicated");
    assert.equal(shortcuts()[0].disabled, true);
    await act(async () => launchReady.resolve());
    assert.deepEqual(actions, [{
      binding: { profileId: "New", viewId: "view-new", session: "session-new" },
      action: "navigate", targetId: undefined, url: "https://web.whatsapp.com/",
    }]);
    assert.equal(shortcuts()[0].disabled, false);
    assert.equal(testHost.querySelector(".ws-accounts .ws-pane-heading"), null);
  } finally {
    await act(async () => testRoot.unmount()); testHost.remove();
    useProfile.setState(previousStore);
    globalThis.__workspaceInvoke = priorInvoke;
  }
});

test("transient viewport rejection retries unchanged geometry instead of leaving the native page hidden", async () => {
  globalThis.MutationObserver = dom.window.MutationObserver;
  const previous = globalThis.__workspaceInvoke;
  const rectangle = HTMLElement.prototype.getBoundingClientRect;
  globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; } observe() { this.callback(); } disconnect() {} };
  globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  HTMLElement.prototype.getBoundingClientRect = function () {
    return this.classList.contains("ws-native-viewport")
      ? { x: 100, y: 120, width: 800, height: 500, top: 120, left: 100, right: 900, bottom: 620 }
      : rectangle.call(this);
  };
  let visibleAttempts = 0;
  globalThis.__workspaceInvoke = async (command, args) => {
    if (command === "workspace_native_state") return {
      activeId: "ViewportRecovery", sources: [{ profileId: "ViewportRecovery", viewId: "view-recover", session: "session-recover", ready: true, targetId: "target-recover" }],
      tabs: [{ id: "target-recover", title: "WhatsApp", url: "https://web.whatsapp.com/" }],
    };
    if (command === "workspace_native_bounds") {
      if (args.visible && ++visibleAttempts === 1) throw Error("stale native viewport");
      return null;
    }
    if (command === "workspace_native_action") return null;
    if (command === "workspace_native_tools" && args.action === "latency") return { url: "https://web.whatsapp.com/", status: "unavailable" };
    // Passive metadata failure must not clear/hide a viewport error.
    if (command === "workspace_native_tools") throw Error("metadata not ready");
    throw Error(command);
  };
  const target = document.createElement("div"); document.body.append(target);
  const nativeRoot = createRoot(target);
  try {
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "ViewportRecovery", suspended: false })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
    assert.match(target.querySelector('[role="alert"]')?.textContent ?? "", /stale native viewport/);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    assert.ok(visibleAttempts >= 2, "failed identical viewport must be retried without a resize event");
    assert.equal(target.querySelector('[role="alert"]'), null, "acknowledged viewport clears only its recovered error");
  } finally {
    await act(async () => nativeRoot.unmount()); target.remove();
    HTMLElement.prototype.getBoundingClientRect = rectangle;
    globalThis.__workspaceInvoke = previous;
  }
});

test("successful state polling clears a prior poll error without requiring a page reload", async () => {
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  const previous = globalThis.__workspaceInvoke;
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  let polls = 0;
  const snapshot = { activeId: "PollRecovery", sources: [{ profileId: "PollRecovery", viewId: "view-poll", session: "session-poll", ready: true, targetId: "poll" }], tabs: [{ id: "poll", title: "WhatsApp", url: "https://web.whatsapp.com/" }] };
  globalThis.__workspaceInvoke = async (command, args) => {
    if (command === "workspace_native_state") {
      if (!args?.cached && ++polls === 1) throw Error("temporary CDP disconnect");
      return snapshot;
    }
    if (command === "workspace_native_tools" && args.action === "latency") return { url: "https://web.whatsapp.com/", status: "unavailable" };
    if (command === "workspace_native_tools") throw Error("metadata not ready");
    if (command === "workspace_native_bounds" || command === "workspace_native_action") return null;
    throw Error(command);
  };
  const target = document.createElement("div"); document.body.append(target);
  const nativeRoot = createRoot(target);
  try {
    await act(async () => nativeRoot.render(React.createElement(NativeBrowserPane, { profileId: "PollRecovery", suspended: false })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
    assert.match(target.querySelector('[role="alert"]')?.textContent ?? "", /temporary CDP disconnect/);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1550)); });
    assert.ok(polls >= 2);
    assert.equal(target.querySelector('[role="alert"]'), null);
  } finally { await act(async () => nativeRoot.unmount()); target.remove(); globalThis.__workspaceInvoke = previous; }
});
