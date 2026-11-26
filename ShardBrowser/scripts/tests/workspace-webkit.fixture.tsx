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
  assert(hit(element), `action is visible and receives pointer input: ${element.textContent}`);
  element.click();
  await pause();
};
const check = (name: string) => checks.push(name);
useLang.getState().setLang("en");
const root = createRoot(document.getElementById("root")!);
function Frame() {
  const { layout, focused } = useWorkspace();
  return <ThemeProvider><AppShell navigationHidden={focused || !layout.navigation} focused={focused}><WorkspacePage /></AppShell><ConfirmHost /><ToastHost /></ThemeProvider>;
}
root.render(<Frame />);

(async () => {
  await until(() => !!button("Full environment settings"), "workspace did not load");
  const trigger = button("Full environment settings")!;
  trigger.focus();
  await click(trigger);
  await until(() => !!dialog()?.querySelector("input"), "editor did not open");
  assert(document.querySelector<HTMLSelectElement>('select[aria-label="Quick account switch"]')?.disabled, "account switching must be disabled during edit");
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
  check("native 760x600 resize preserves visible workspace controls");
  phase = "account-switch";
  const switcher = document.querySelector<HTMLSelectElement>('select[aria-label="Quick account switch"]')!;
  switcher.value = "Beta";
  switcher.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => document.querySelector(".ws-content-heading h2")?.textContent === "Beta", "account switch did not update workspace");
  check("account switch updates the workspace after editor close");
  send({ status: "passed", checks, fixtureOnly: true });
})().catch((error) => send({
  status: "failed", phase, checks, error: String(error),
  expanded: useProfile.getState().expanded, text: document.body.innerText,
}));
