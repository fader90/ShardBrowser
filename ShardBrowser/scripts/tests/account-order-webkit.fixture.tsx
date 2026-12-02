import React, { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useAccountOrder } from "./pages/workspace/useAccountOrder";
import { useShortcutReorder } from "./pages/workspace/useShortcutReorder";
import { ACCOUNT_ORDER_KEY } from "./pages/workspace/accountOrderModel";
const checks: string[] = [], opens: string[] = [];
const send = value => window.webkit.messageHandlers.workspaceTest.postMessage(value);
window.addEventListener("error", e => send({ status: "failed", error: e.message, checks }));
window.addEventListener("unhandledrejection", e => send({ status: "failed", error: String(e.reason), checks }));
const pause = (ms = 25) => new Promise(r => setTimeout(r, ms));
const until = async (condition: () => boolean, message: string) => {
  const end = performance.now() + 2000;
  while (!condition() && performance.now() < end) await pause();
  assert(condition(), message);
};
const assert = (value, message) => { if (!value) throw new Error(message); };
const initial = Array.from({ length: 18 }, (_, i) => ({ id: `account-${i}`, name: `Account ${i}`, pinned: false, created_at: `@${100 + i}` })).reverse();
let update: (profiles: typeof initial) => void, filter: (value: boolean) => void, enable: (value: boolean) => void;
function Fixture() {
  const [profiles, setProfiles] = useState(initial), [filtered, setFiltered] = useState(false), [disabled, setDisabled] = useState(false);
  update = value => flushSync(() => setProfiles(value));
  filter = value => flushSync(() => setFiltered(value));
  enable = value => flushSync(() => setDisabled(value));
  const model = useAccountOrder(profiles as any, true);
  const visible = model.profiles.filter(p => !filtered || ["account-0", "account-2"].includes(p.id));
  const sorting = useShortcutReorder(visible.map(p => p.id), model.reorder, disabled, {
    containerSelector: ".ws-account-list", itemAttribute: "data-account-order-id",
  });
  const shown = sorting.preview ? [...visible].sort((a,b) => sorting.preview!.indexOf(a.id) - sorting.preview!.indexOf(b.id)) : visible;
  return <div className="ws-account-list" style={{ height: 300, width: 250, overflow: "auto" }}>
    {shown.map(p => <div key={p.id} data-account-order-id={p.id} className={`ws-account-row${sorting.dragging === p.id ? " is-reordering" : ""}`}>
      <button className="ws-account" style={{ height: 50 }} onPointerDown={e => sorting.pointerDown(e, p.id)} onKeyDown={e => sorting.keyDown(e, p.id)}
        onClick={() => { if (sorting.shouldOpen()) opens.push(p.id); }}>{p.name}</button>
    </div>)}
  </div>;
}
const ids = () => [...document.querySelectorAll<HTMLElement>("[data-account-order-id]")].map(e => e.dataset.accountOrderId);
const button = (index = 0) => document.querySelectorAll<HTMLButtonElement>(".ws-account")[index];
const point = (b: Element) => { const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] as const; };
const pointer = (target: EventTarget, type: string, x: number, y: number) => target.dispatchEvent(new PointerEvent(type, { pointerId: 7001, isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
HTMLElement.prototype.setPointerCapture = () => {};
HTMLElement.prototype.hasPointerCapture = () => false;
createRoot(document.getElementById("root")!).render(<Fixture />);
(async () => {
  await pause(90); assert(ids()[0] === "account-0", "oldest first on first load");
  let first = button(), [x,y] = point(first);
  pointer(first,"pointerdown",x,y); pointer(window,"pointerup",x,y); first.click(); await pause();
  assert(opens.length === 1, "single click switches once");
  pointer(first,"pointerdown",x,y); await until(() => !!document.querySelector(".is-reordering"), "long press activates within budget");
  assert(document.querySelector(".is-reordering"), "long press activates account drag");
  const [dx,dy] = point(button(3)); pointer(window,"pointermove",dx,dy + 6);
  await until(() => ids()[3] === "account-0", "drag preview reaches the target row");
  assert(ids()[3] === "account-0" && JSON.parse(localStorage.getItem(ACCOUNT_ORDER_KEY)!)[0] === "account-0", "drag previews without saving");
  pointer(window,"pointerup",dx,dy + 6); first.click(); await pause();
  assert(ids()[3] === "account-0" && opens.length === 1, "drop saves and suppresses account switching");
  const saved = ids();
  update([{ id:"new-account", name:"New", pinned:false, created_at:"@500" }, ...initial]); await pause();
  assert(ids().at(-1) === "new-account" && ids().slice(0,-1).join() === saved.join(), "reload preserves custom order and appends new profile");
  checks.push("single click switches; long hold previews then persists; no accidental switch; backend reload appends newest last");
  first = button(); [x,y] = point(first);
  pointer(first,"pointerdown",x,y); await pause(380); pointer(window,"pointermove",x,y + 120); await pause();
  window.dispatchEvent(new KeyboardEvent("keydown",{ key:"Escape",bubbles:true,cancelable:true })); await pause();
  assert(ids().slice(0,-1).join() === saved.join(), "Escape restores order");
  pointer(first,"pointerdown",x,y); pointer(window,"pointermove",x,y+20); await pause(380);
  assert(!document.querySelector(".is-reordering"), "scroll before hold cancels reordering");
  pointer(first,"pointerdown",x,y); await pause(380); enable(true); await pause();
  assert(!document.querySelector(".is-reordering"), "panel disabling cancels drag");
  enable(false); await pause();
  checks.push("Escape, pre-hold scroll and hidden/disabled panel cancel without storage changes");
  const beforeFilter = JSON.parse(localStorage.getItem(ACCOUNT_ORDER_KEY)!);
  filter(true); await pause(); first = button(); first.focus();
  first.dispatchEvent(new KeyboardEvent("keydown",{ key:"ArrowDown",altKey:true,bubbles:true })); await pause();
  const afterFilter = JSON.parse(localStorage.getItem(ACCOUNT_ORDER_KEY)!);
  assert(afterFilter.length === beforeFilter.length && afterFilter.filter(id => !["account-0","account-2"].includes(id)).join() === beforeFilter.filter(id => !["account-0","account-2"].includes(id)).join(), "filtered keyboard reorder keeps hidden accounts");
  filter(false); await pause();
  const nav = document.querySelector<HTMLElement>(".ws-account-list")!; nav.scrollTop=0;
  first = button(); [x,y] = point(first); pointer(first,"pointerdown",x,y);
  await until(() => !!document.querySelector(".is-reordering"), "overflow drag activates");
  const bounds = nav.getBoundingClientRect(); pointer(window,"pointermove",x,bounds.bottom-3);
  await until(() => nav.scrollTop > 20, "overflow receives animation frames");
  assert(nav.scrollTop > 20, "account overflow auto-scrolls while dragging");
  pointer(window,"pointercancel",x,bounds.bottom-3); await pause(); const stopped=nav.scrollTop; await pause(75);
  assert(nav.scrollTop === stopped && !document.querySelector(".is-reordering"), "cancel stops frame loop");
  checks.push("filtered keyboard ordering preserves hidden profiles; overflow scroll stops on cancel");
  send({ status:"passed",checks,input:"production account order hook and pointer state machine; synthetic input, not OS mouse acceptance" });
})().catch(e => send({ status:"failed",error:String(e),checks,ids:ids(),rows:[...document.querySelectorAll("[data-account-order-id]")].slice(0,5).map(row => ({ id:row.getAttribute("data-account-order-id"), bounds:row.getBoundingClientRect().toJSON() })),container:document.querySelector(".ws-account-list")?.getBoundingClientRect().toJSON(),dragging:document.querySelector(".is-reordering")?.getAttribute("data-account-order-id") }));
