// Production components/CSS, system WKWebView; native IPC below is deterministic test data.
import React from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@proxyshard/shardx-ui-kit";
import { WorkspacePage } from "./pages/workspace";
import { AppShell } from "./widgets/AppShell/AppShell";
import { useWorkspace } from "./pages/workspace/state";
import { useProfile } from "./entities/profile";
import { useLang } from "./shared/i18n";
const checks: string[] = [], measurements: any[] = [], calls: any[] = [];
let phase = "mount";
const send = value => window.webkit.messageHandlers.workspaceTest.postMessage(value);
window.addEventListener("error", e => send({ status: "failed", phase, checks, error: e.message }));
window.addEventListener("unhandledrejection", e => send({ status: "failed", phase, checks, error: String(e.reason) }));
const profiles = Array.from({ length: 150 }, (_, i) => ({ id: `scroll-${i}`, name: `Account ${i}`, tags: [], notes: `Notes ${i}`, folder: i % 2 ? "Team" : "", pinned: false, proxy_id: null, extensions: [] }));
globalThis.__workspaceInvoke = async (command, args) => {
  if (command === "profile_accounts_get" || command === "profile_accounts_list") return [];
  if (command === "profile_accounts_validate" || command === "profile_accounts_save") return null;
  calls.push({ command, args });
  if (command === "workspace_info") return { single_window: { available: true } };
  if (command === "profile_get") return { name: args.id, _meta: { id: args.id }, navigator: {} };
  throw new Error(`Unexpected scroll fixture IPC: ${command}`);
};
const pause = (ms = 25) => new Promise(r => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
const until = async (f, m) => { for (let i = 0; i < 120; i++) { if (f()) return; await pause(); } throw new Error(m); };
const q = (s: string) => document.querySelector<HTMLElement>(s)!;
const hit = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); };
const click = async (e: HTMLElement) => { assert(e && hit(e), `hit target ${e?.textContent || e?.getAttribute("aria-label")}`); e.click(); await pause(); };
const input = async (e: HTMLInputElement, value: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); await pause(); };
useLang.getState().setLang("en");
useWorkspace.setState({ activeId: "scroll-0", focused: false });
useProfile.setState({ profiles, running: {}, status: "ready", init: async () => {}, startProcessPolling: () => () => {} });
function Frame() { const { focused, layout } = useWorkspace(); return <ThemeProvider><AppShell focused={focused} navigationHidden={!layout.navigation} headerHidden={!layout.header}><WorkspacePage /></AppShell></ThemeProvider>; }
createRoot(document.getElementById("root")!).render(<Frame />);
const toggle = async (name: string) => {
  const summary = q(".ws-layout-control summary"); await click(summary);
  assert(![...document.querySelectorAll(".ws-layout-menu label")].some(e => e.textContent === "Profiles"), "layout menu no longer has an account-bar toggle");
  const label = [...document.querySelectorAll<HTMLElement>(".ws-layout-menu label")].find(e => e.textContent === name)!;
  await click(label.querySelector("input")!);
  const details = q(".ws-layout-control") as HTMLDetailsElement; if (details) details.open = false; await pause();
};
const scrollRender = async (selector: string) => {
  const e = q(selector), max = e.scrollHeight - e.clientHeight;
  assert(max > 100, `${selector} actually overflows`);
  const samples: number[] = []; let previous = performance.now();
  for (let i = 0; i <= 60; i++) {
    e.scrollTop = max * (i <= 30 ? i / 30 : (60 - i) / 30);
    await new Promise(requestAnimationFrame);
    const now = performance.now(); samples.push(now - previous); previous = now;
    assert(hit(q(".ws-account-toggle")) && hit(q(".ws-site-add-shortcut")) && hit(q(".ws-management-trigger")) && hit(q(".ws-layout-control summary")), "fixed controls stay hit-testable while scrolling");
    if (i === 30) assert(Math.abs(e.scrollTop - max) <= 2, `${selector} reaches bottom`);
  }
  assert(e.scrollTop < 2, `${selector} returns to top`);
  const sorted = samples.slice(1).sort((a, b) => a - b), p95 = sorted[Math.floor(sorted.length * .95)];
  measurements.push({ selector, input: "61 requestAnimationFrame scrollTop steps down and back (render stress, not hardware wheel)", items: e.children.length, maxScroll: max, p95FrameMs: p95, maxFrameMs: Math.max(...sorted) });
  assert(p95 < 50 && Math.max(...sorted) < 250, `${selector} render frame budget p95<50ms and max<250ms`);
};
(async () => {
  await until(() => q(".ws-account-toggle"), "workspace did not mount");
  assert(q(".ws-workspace-rail .ws-home-toggle") && !q(".ws-focus-toggle"), "one fixed top home button replaces separate account and focus actions");
  assert(!q(".ws-stage-header") && !q(".app-location"), "redundant workspace title row is removed even with header enabled");
  assert(!q(".ws-content-heading") && !q(".ws-actions") && !q(".ws-command-bar") && !q(".ws-inspector") && q(".ws-accounts"), "default layout enables management navigation only");
  await click(q(".ws-footer-restore"));
  useWorkspace.getState().updateLayout({ header: true }); await pause();
  const controls = [".ws-switch-trigger", ".ws-footer", ".ws-appearance .app-theme-switch", ".ws-appearance .app-version"].map(s => q(s));
  for (let i = 0; i < controls.length; i++) { assert(hit(controls[i]), "bottom control visible"); if(i) assert(controls[i].getBoundingClientRect().left >= controls[i-1].getBoundingClientRect().right, "bottom actions follow reference positions"); }
  const rail = q(".ws-workspace-rail").getBoundingClientRect();
  const layoutIcon = q(".ws-rail-controls .ws-layout-control summary");
  const management = q(".ws-rail-controls .ws-management-trigger");
  assert(hit(layoutIcon) && hit(management) && !layoutIcon.textContent?.trim() && !management.textContent?.trim(), "fixed rail contains icon-only layout and management controls");
  assert(layoutIcon.getBoundingClientRect().bottom < management.getBoundingClientRect().top && rail.bottom - management.getBoundingClientRect().bottom <= 10, "layout sits directly above management at the bottom of the full-height rail");
  assert(rail.bottom === q(".ws-root").getBoundingClientRect().bottom && rail.top === q(".ws-accounts").getBoundingClientRect().top, "fixed rail spans the footer and profiles begin directly below titlebar");
  assert(q(".ws-content-heading").getBoundingClientRect().height <= 40 && !q(".ws-eyebrow"), "account heading is one compact row without redundant eyebrow");
  phase = "navigation-toggle";
  await toggle("Management navigation");
  assert(!q(".ws-accounts") && !q(".ws-service-rail-slot").hidden && hit(q(".ws-site-scroll button")) && hit(management), "navigation hides profiles but keeps social sites and management reachable");
  assert(hit(q(".ws-account-toggle")), "home remains reachable without navigation");
  await toggle("Footer");
  assert(!q(".ws-command-bar") && !q(".ws-footer") && hit(q(".ws-footer-restore")), "footer-off removes the complete bottom strip and exposes an independent recovery icon");
  assert(hit(layoutIcon) && hit(management), "layout and management remain fixed when the footer is disabled");
  await click(q(".ws-account-toggle")); assert(q(".ws-accounts") && useWorkspace.getState().layout.navigation, "home restores navigation and profiles together");
  await click(q(".ws-account-toggle")); assert(!q(".ws-accounts") && !q(".ws-command-bar"), "home enters focus and collapses accounts");
  await click(q(".ws-account-toggle")); assert(q(".ws-accounts") && !q(".ws-command-bar"), "home restores accounts without overriding hidden-footer preference");
  await click(q(".ws-footer-restore")); assert(q(".ws-command-bar"), "rail restores all bottom actions");
  checks.push("compact account toolbar without redundant title strip; full-height rail with fixed icon-only layout above management; navigation collapses profiles but retains social sites; whole-footer hide/recovery preserves rail controls");
  phase = "add-websites";
  await click(q(".ws-site-add-shortcut")); await until(() => q(".ws-shortcut-dialog[open]"), "plus opens website manager");
  for (let i = 0; i < 24; i++) {
    await input(q(".ws-shortcut-dialog label:first-of-type input") as HTMLInputElement, `Social ${i}`);
    await input(q(".ws-shortcut-dialog label:nth-of-type(2) input") as HTMLInputElement, `https://example.com/social/${i}`);
    await click(q(".ws-shortcut-dialog button[type=submit]"));
  }
  assert(JSON.parse(localStorage.getItem("niuniu.website-shortcuts.v1")!).length === 24, "24 websites are persisted, not temporary navigation");
  await input(q(".ws-shortcut-dialog label:first-of-type input") as HTMLInputElement, "Duplicate");
  await input(q(".ws-shortcut-dialog label:nth-of-type(2) input") as HTMLInputElement, "https://example.com/social/0");
  await click(q(".ws-shortcut-dialog button[type=submit]")); assert(q(".ws-shortcut-dialog [role=alert]").textContent?.includes("already"), "duplicates are rejected without losing sites");
  await input(q(".ws-shortcut-dialog label:nth-of-type(2) input") as HTMLInputElement, "javascript:alert(1)");
  await click(q(".ws-shortcut-dialog button[type=submit]")); assert(q(".ws-shortcut-dialog [role=alert]").textContent?.includes("HTTP"), "non-web protocols are rejected");
  await click(q('.ws-shortcut-dialog [aria-label="Remove Social 0"]'));
  assert(JSON.parse(localStorage.getItem("niuniu.website-shortcuts.v1")!).length === 23, "remove persists without touching defaults");
  await click(q(".ws-shortcut-dialog header button"));
  assert(document.querySelectorAll(".ws-site-scroll [data-shortcut-id]").length === 29 && document.activeElement === q(".ws-site-add-shortcut"), "all additions are in rail and close returns focus to plus");
  assert(document.querySelectorAll(".ws-site-scroll .ws-site-remove").length === 29, "each website retains its separate removal action");
  checks.push("plus creates/removes persistent websites before browser startup, duplicate/invalid URLs show errors, focus returns correctly");
  phase = "narrow-scrolling";
  send({ type: "resize", width: 760, height: 600 }); await until(() => innerWidth === 760, "narrow resize");
  const before = calls.length; const pageScroll = q(".ws-content").scrollTop;
  await scrollRender(".ws-site-scroll"); await scrollRender(".ws-account-list");
  assert(calls.length === before && !calls.some(c => /launch|start|profile_list/.test(c.command)), "scrolling triggers no profile reloads, browser starts or IPC");
  assert(q(".ws-content").scrollTop === pageScroll, "scrolling each list is isolated from browser content");
  assert(document.documentElement.scrollWidth <= innerWidth, "minimum-size layout has no horizontal document overflow");
  await click(q(".ws-account-toggle")); assert(!q(".ws-command-bar") && !q(".ws-accounts"), "focus removes profiles and bottom actions");
  await click(q(".ws-account-toggle")); assert(q(".ws-accounts") && q(".ws-command-bar"), "home restores management at minimum size");
  checks.push("29 website and 150 account items scroll bottom-to-top at 760x600 within render budgets; fixed controls remain reachable; no scroll-triggered IPC or page scroll");
  send({ status: "passed", checks, measurements, fixtureOnly: true, nativeHostingAccepted: false });
})().catch(e => send({ status: "failed", phase, checks, measurements, error: String(e), text: document.body.innerText }));
