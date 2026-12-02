// Runs the real launcher components in WKWebView with deterministic IPC data.
// This fixture tests UI behavior; it does not certify browser viewport hosting.
import React from "react";
import { createRoot } from "react-dom/client";
import { WorkspacePage } from "./pages/workspace";
import { ConfirmHost } from "./widgets/ConfirmHost/ConfirmHost";
import { ToastHost } from "./widgets/ToastHost/ToastHost";
import { useProfile } from "./entities/profile";
import { useLang } from "./shared/i18n";
import { ThemeProvider } from "@proxyshard/shardx-ui-kit";
import { AppShell } from "./widgets/AppShell/AppShell";
import { useWorkspace } from "./pages/workspace/state";

const checks: string[] = [];
let phase = "mount";
let failSave = false;
const records = ["Alpha", "Beta"].map((id) => ({
  name: id, _meta: { id, extensions: [] }, navigator: { user_agent: `${id}-agent` },
}));
const profiles = records.map((record) => ({
  id: record._meta.id, name: record.name, tags: [], folder: "", proxy_id: null, pinned: false, extensions: [],
}));
globalThis.__workspaceInvoke = async (command, args) => {
  if (command === "profile_accounts_get" || command === "profile_accounts_list") return [];
  if (command === "profile_accounts_validate" || command === "profile_accounts_save") return null;
  if (command === "profile_get") return structuredClone(records.find((record) => record._meta.id === args.id));
  if (command === "profile_list") return profiles;
  if (command === "proxy_list" || command === "fingerprint_list" || command === "extension_list" || command === "gpu_compat_report") return [];
  if (command === "process_list") return [];
  if (command === "workspace_info") return { config_root: "/fixture/config", data_root: "/fixture/data", runtime_root: "/fixture/runtime", api_port: 40326, view_transport: "engine_native_abi_pending", single_window: { available: false, transport: "engine_native_abi_pending", engine_version: "158.0.8127.36", engine_build: "4", reason: "fixed engine native view ABI pending" } };
  if (command === "host_screen") return [1280, 800];
  if (command === "profile_save" && failSave) throw new Error("fixture: disk write rejected");
  throw new Error(`Unexpected fixture IPC: ${command}`);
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
const button = (label, parent: ParentNode = document) => [...parent.querySelectorAll("button")].find((element) => element.textContent?.trim() === label);
const hit = (element: Element) => {
  const rect = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
};
const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;
const click = async (element: HTMLElement) => {
  assert(element, "action target exists");
  element.scrollIntoView({ block: "center" });
  await pause();
  const rect = element.getBoundingClientRect();
  const receiver = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  assert(hit(element), `action is visible and receives pointer input: ${element.textContent}; `
    + `rect=${JSON.stringify({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })}; `
    + `receiver=${receiver?.tagName}.${(receiver as HTMLElement | null)?.className}`);
  element.click();
  await pause();
};
const check = (name: string) => checks.push(name);
useLang.getState().setLang("en");
useWorkspace.getState().updateLayout({ header: true, footer: true });
const root = createRoot(document.getElementById("root")!);
function Frame() {
  const { layout, focused } = useWorkspace();
  return <ThemeProvider><AppShell navigationHidden={focused || !layout.navigation} focused={focused} headerHidden={!layout.header}><WorkspacePage /></AppShell><ConfirmHost /><ToastHost /></ThemeProvider>;
}
root.render(<Frame />);

(async () => {
  await until(() => !!document.querySelector(".ws-account"), "workspace did not load");
  phase = "focused-layout-controls";
  const regionControl = (label: string) => [...document.querySelectorAll(".ws-layout-menu label")]
    .find(element => element.textContent === label)?.querySelector<HTMLInputElement>("input");
  const openLayout = async () => {
    document.querySelector<HTMLDetailsElement>(".ws-layout-control")!.open = true;
    await pause();
  };
  await openLayout();
  assert(!regionControl("Header")!.checked && !regionControl("Footer")!.checked,
    "layout switches show effective visibility in focus mode");
  await click(regionControl("Header")!);
  assert(!useWorkspace.getState().focused && !!document.querySelector(".ws-actions"),
    "one toolbar click exits focus and renders its actions");
  assert(!document.querySelector(".ws-bottom-bar"), "enabling the header keeps the hidden footer closed");
  // AppShell reparents its compact frame when focus changes; use the live menu.
  await openLayout();
  await click(regionControl("Footer")!);
  assert(!!document.querySelector(".ws-bottom-bar"), "one footer click renders account and theme controls");
  document.querySelector<HTMLDetailsElement>(".ws-layout-control")!.open = false;
  await pause();
  check("focus layout switches match visible regions and enable each region on the first click");
  phase = "persistent-account-control";
  const accountToggle = () => document.querySelector<HTMLButtonElement>(".ws-account-toggle")!;
  assert(hit(accountToggle()), "account control is visible before launching a browser");
  await click(accountToggle());
  assert(!document.querySelector(".ws-accounts"), "account control collapses the panel");
  assert(accountToggle().getAttribute("aria-expanded") === "false" && hit(accountToggle()), "collapsed account control stays visible");
  await click(accountToggle());
  assert(!!document.querySelector("#ws-account-panel"), "account control reopens the panel");
  assert(!useWorkspace.getState().focused, "home returns to management when reopening accounts");
  assert(document.querySelector(".ws-bottom-bar") && document.querySelector(".ws-content-heading") && !document.querySelector(".app-shell-header"), "management restores its compact toolbar without the removed title strip");
  await click(accountToggle());
  assert(!document.querySelector(".ws-accounts") && hit(accountToggle()), "focus mode keeps the account control reachable");
  await click(accountToggle());
  assert(!!document.querySelector(".ws-accounts") && !useWorkspace.getState().focused, "home expands accounts and returns to management");
  check("fixed account control collapses and reopens profiles before launch and from focus mode");
  const trigger = button("Full environment settings")!;
  trigger.focus();
  await click(trigger);
  await until(() => !!dialog()?.querySelector("input"), "editor did not open");
  assert(document.querySelector<HTMLButtonElement>('button[aria-label="Quick account switch"]')?.disabled, "account switching must be disabled during edit");
  phase = "desktop-settings-grid";
  const desktopEditor = dialog();
  const desktopGrid = desktopEditor.querySelector<HTMLElement>(".inline-editor > .grid")!;
  const desktopTracks = getComputedStyle(desktopGrid).gridTemplateColumns.trim().split(/\s+/);
  assert(desktopTracks.length === 2, `environment settings use two readable columns on desktop, got ${desktopTracks.length}`);
  const desktopEditorRect = desktopEditor.getBoundingClientRect();
  const groups = [...desktopGrid.children] as HTMLElement[];
  for (const group of groups) {
    const groupRect = group.getBoundingClientRect();
    assert(groupRect.left >= desktopEditorRect.left && groupRect.right <= desktopEditorRect.right,
      `environment setting group stays inside the drawer: ${group.className}`);
  }
  const detachedControl = [...desktopGrid.querySelectorAll<HTMLElement>("input, textarea, [role=combobox]")]
    .find((control) => {
      const group = control.closest<HTMLElement>(".inline-editor > .grid > div");
      if (!group) return true;
      const controlRect = control.getBoundingClientRect();
      const groupRect = group.getBoundingClientRect();
      return controlRect.left < groupRect.left - 1 || controlRect.right > groupRect.right + 1;
    });
  assert(!detachedControl, `settings control must remain aligned under its own field group: ${detachedControl?.outerHTML}`);
  check("desktop environment settings keep labels and dropdowns in readable aligned columns");
  phase = "select-portal";
  const cpu = [...dialog().querySelectorAll<HTMLButtonElement>("button[aria-haspopup=listbox]")].find((element) => element.previousElementSibling?.textContent === "CPU cores (fingerprint)");
  assert(cpu, "CPU field exists");
  await click(cpu!);
  await until(() => !!document.querySelector('[role="listbox"]'), "CPU menu did not open");
  const option = button("4", document.querySelector('[role="listbox"]')!)!;
  await click(option);
  assert(useProfile.getState().draft?.hardware_concurrency === 4, "CPU choice reaches the real editor state");
  check("select portal is visible, hit-testable and updates the draft");
  await click(cpu!);
  await until(() => !!document.querySelector('[role="listbox"]'), "CPU menu did not reopen");
  cpu!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true }));
  await pause();
  assert(!!document.querySelector('[role="listbox"]'), "IME Escape must not close the active menu");
  assert(!document.querySelector('[role="dialog"]'), "IME Escape must not request editor discard");
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  cpu!.dispatchEvent(escape);
  await pause();
  assert(escape.defaultPrevented && !document.querySelector('[role="listbox"]') && !!dialog(), "Escape closes only the select and cancels the native dialog default");
  assert(!document.querySelector('[role="dialog"]'), "select Escape must not request editor discard");
  check("Escape and IME composition preserve the editor");
  phase = "proxy-portal";
  await click(button("— direct connection —", dialog())!);
  await until(() => !!button("Create new proxy"), "proxy picker did not open");
  assert(hit(button("Create new proxy")!), "proxy picker receives pointer input above the editor");
  const proxyEscape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  window.dispatchEvent(proxyEscape);
  await pause();
  assert(proxyEscape.defaultPrevented && !!dialog(), "Escape closes only the proxy picker");
  check("proxy picker is visible and Escape keeps the editor open");
  phase = "discard-confirmation";
  await click(button("Close", dialog())!);
  await until(() => !!document.querySelector('[role="dialog"]'), "discard confirmation did not render");
  await click(button("Cancel", document.querySelector('[role="dialog"]')!)!);
  assert(!!dialog(), "canceling discard preserves the editor");
  check("cancel discard keeps the draft open");
  await click(button("Close", dialog())!);
  await until(() => !!document.querySelector('[role="dialog"]'), "discard confirmation did not reopen");
  await click(button("OK", document.querySelector('[role="dialog"]')!)!);
  await until(() => !dialog(), "confirming discard did not close the editor");
  assert(document.activeElement === trigger, "editor restores focus to its trigger");
  check("confirmed discard closes the editor and restores focus");
  phase = "save-error";
  await click(trigger);
  await until(() => !!dialog()?.querySelector("input"), "editor did not reopen");
  failSave = true;
  await click(button("Save changes", dialog())!);
  await until(() => document.body.textContent?.includes("fixture: disk write rejected"), "save error did not render");
  const toast = [...document.querySelectorAll("div")].find((element) => element.textContent === "Error: fixture: disk write rejected" && element.children.length === 0);
  assert(toast && hit(toast), "save error must be visible above the editor");
  assert(!!useProfile.getState().draft, "failed save preserves the draft");
  check("failed save retains the draft and shows a visible error");
  useProfile.getState().cancelEdit();
  await until(() => !dialog(), "editor did not close after fixture cleanup");
  phase = "narrow-layout";
  send({ type: "resize", width: 760, height: 600 });
  await until(() => window.innerWidth === 760, "native resize did not reach WebKit");
  assert(document.documentElement.scrollWidth <= window.innerWidth, "minimum-size workspace must not overflow horizontally");
  assert(hit(document.querySelector(".ws-dock")!), "account switch and layout dock remain visible");
  await click(accountToggle());
  assert(!document.querySelector(".ws-accounts") && hit(accountToggle()), "collapsed account control remains reachable at 760x600");
  await click(accountToggle());
  assert(!!document.querySelector(".ws-accounts"), "account panel reopens at 760x600");
  check("native 760x600 resize preserves visible workspace controls");
  phase = "compact-account-controls";
  const segments = [...document.querySelectorAll<HTMLButtonElement>(".ws-account-status button")];
  for (const segment of segments) assert(hit(segment), "all account status segments receive pointer input at minimum width");
  const folderSelect = document.querySelector<HTMLButtonElement>(".ws-account-folder button[aria-haspopup='listbox']")!;
  assert(hit(folderSelect) && folderSelect.textContent?.includes("All folders"), "folder picker is visible and reachable");
  await click(folderSelect);
  const folderMenu = document.querySelector<HTMLElement>("[role=listbox]")!;
  assert(folderMenu && hit([...folderMenu.querySelectorAll("button")].find(button => button.textContent?.includes("Unfiled"))!),
    "folder choices use the accessible portal menu");
  await click([...folderMenu.querySelectorAll("button")].find(button => button.textContent?.includes("Unfiled"))!);
  assert(document.querySelector(".ws-account-folder button[aria-haspopup='listbox']")?.textContent?.includes("Unfiled"),
    "folder selection updates the trigger");
  await click(segments[1]);
  assert(document.querySelectorAll(".ws-account").length === 0, "running segment filters the real account list");
  await click(document.querySelector<HTMLButtonElement>(".ws-account-empty button")!);
  assert(document.querySelectorAll(".ws-account").length === 2, "empty-state reset restores accounts");
  for (const control of document.querySelectorAll(".ws-account-row-actions button")) assert(hit(control), "selected account actions fit within the panel");
  await click(document.querySelector<HTMLButtonElement>(".ws-management-trigger")!);
  await until(() => !!document.querySelector(".ws-management-dialog[open]"), "management menu did not open at minimum size");
  for (const control of document.querySelectorAll(".ws-management-dialog .app-nav-item")) assert(hit(control), "every management option fits at minimum size");
  await click(document.querySelector<HTMLButtonElement>(".ws-management-heading button")!);
  check("760x600 account filters, empty-state reset, selected-account actions and integrated management receive pointer input");

  phase = "narrow-settings-grid";
  await click(button("Full environment settings")!);
  await until(() => !!dialog()?.querySelector(".inline-editor > .grid"), "environment settings grid did not reopen");
  const editor = dialog();
  const editorGrid = editor.querySelector<HTMLElement>(".inline-editor > .grid")!;
  assert(getComputedStyle(editorGrid).gridTemplateColumns.trim().split(/\s+/).length === 1,
    "settings switch to a single aligned column at the minimum window width");
  const editorRect = editor.getBoundingClientRect();
  const overflowingControl = [...editor.querySelectorAll<HTMLElement>("input, textarea, [role=combobox]")]
    .find((control) => {
      const rect = control.getBoundingClientRect();
      return rect.left < editorRect.left || rect.right > editorRect.right;
    });
  assert(!overflowingControl, "settings labels and controls stay aligned within the editor surface");
  check("environment setting controls remain aligned at minimum window width");
  useProfile.getState().cancelEdit();
  await until(() => !dialog(), "environment settings did not close after layout verification");
  phase = "account-switch";
  const switcher = document.querySelector<HTMLButtonElement>('button[aria-label="Quick account switch"]')!;
  await click(switcher);
  await click(document.querySelector('[data-folder="all"]')!);
  await click(document.querySelector('[data-account-id="Beta"]')!);
  await until(() => document.querySelector(".ws-content-heading h2")?.textContent === "Beta", "account switch did not update workspace");
  check("account switch updates the workspace after editor close");
  send({ status: "passed", checks, fixtureOnly: true });
})().catch((error) => send({
  status: "failed", phase, checks, error: String(error),
  expanded: useProfile.getState().expanded, text: document.body.innerText,
}));
