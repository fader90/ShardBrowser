(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NiuniuConversationPosition = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_ENTRIES = 200;
  const MAX_AGE = 90 * 24 * 60 * 60 * 1000;
  const SELECTOR = '[data-testid="msg-container"], .shardx-archived-message';

  function messageId(node) {
    return node.classList.contains("shardx-archived-message")
      ? "archive:" + (node.dataset.messageId || "")
      : node.getAttribute("data-id") || node.closest("[data-id]")?.getAttribute("data-id") || "";
  }

  function create(options) {
    const win = options.window, doc = options.document;
    const now = options.now || Date.now;
    const setTimer = options.setTimer || ((fn, ms) => win.setTimeout(fn, ms));
    const clearTimer = options.clearTimer || (id => win.clearTimeout(id));
    let active = null, restoring = null, suspended = false, destroyed = false;
    let generation = 0, resolving = null, resolvingSurface = null, resolvedAt = -Infinity, timer = null, flushTimer = null, captureTimer = null;
    let observer = null, resizeObserver = null, lastResult = "idle";
    let entries = new Map();
    try {
      const stored = options.read();
      for (const item of Array.isArray(stored?.entries) ? stored.entries.slice(0, MAX_ENTRIES) : []) {
        if (!item || typeof item.key !== "string" || item.key.length > 600
          || !Number.isFinite(item.at) || now() - item.at > MAX_AGE
          || !Array.isArray(item.anchors)) continue;
        const anchors = item.anchors.filter(anchor => typeof anchor?.id === "string"
          && anchor.id && anchor.id.length < 500 && Number.isFinite(anchor.offset)).slice(0, 6);
        if (!anchors.length && item.bottom !== true) continue;
        entries.set(item.key, { key: item.key, at: item.at, bottom: item.bottom === true, anchors });
      }
    } catch (_) { /* Unavailable storage must never prevent normal chat use. */ }

    function surface() {
      try { return options.getSurface(); } catch (_) { return null; }
    }
    function sameSurface(a, b) {
      return Boolean(a?.element?.isConnected && a.element === b?.element && a.token === b.token);
    }
    function flush() {
      if (flushTimer) clearTimer(flushTimer);
      flushTimer = null;
      entries = new Map([...entries].filter(([, item]) => now() - item.at <= MAX_AGE)
        .sort((a, b) => b[1].at - a[1].at).slice(0, MAX_ENTRIES));
      try { options.write({ version: 1, entries: [...entries.values()] }); } catch (_) {}
    }
    function capture() {
      if (!active || suspended || doc.hidden || restoring || lastResult === "anchor-unavailable"
        || !sameSurface(active.surface, surface())) return;
      const el = active.surface.element;
      const viewport = el.getBoundingClientRect();
      if (el.clientHeight < 1 || viewport.height < 1) return;
      const anchors = [];
      for (const node of el.querySelectorAll(SELECTOR)) {
        const rect = node.getBoundingClientRect();
        if (anchors.length && rect.top >= viewport.bottom) break;
        if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
        const id = messageId(node);
        if (id && id.length < 500) anchors.push({ id, offset: rect.top - viewport.top });
        if (anchors.length === 6) break;
      }
      if (!anchors.length) return;
      active.snapshot = {
        key: active.key, at: now(),
        bottom: el.scrollHeight - el.clientHeight - el.scrollTop <= 3,
        anchors,
      };
      entries.set(active.key, active.snapshot);
      if (!flushTimer) flushTimer = setTimer(flush, 250);
    }
    function checkpoint() {
      if (captureTimer) clearTimer(captureTimer);
      captureTimer = null;
      capture();
      flush();
    }
    function schedule() {
      if (!destroyed && !timer) timer = setTimer(tick, 100);
    }
    function stopRestore(result) {
      restoring = null;
      lastResult = result;
    }
    function tick() {
      timer = null;
      if (destroyed || suspended || doc.hidden || !active) return;
      if (!sameSurface(active.surface, surface())) {
        void refresh(true);
        return;
      }
      if (!restoring) return;
      const el = active.surface.element, record = restoring.record;
      const viewport = el.getBoundingClientRect();
      if (el.clientHeight < 1 || viewport.height < 1) { schedule(); return; }
      if (now() > restoring.deadline) {
        // Keep an unresolved bookmark until a real user scrolls. Do not replace
        // it with whatever the virtual list happened to render on timeout.
        stopRestore(restoring.found ? "restored" : "anchor-unavailable");
        return;
      }
      if (record.bottom) {
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        restoring.found = true;
      } else {
        const nodes = new Map([...el.querySelectorAll(SELECTOR)].map(node => [messageId(node), node]));
        const anchor = record.anchors.find(item => nodes.has(item.id));
        if (anchor) {
          const drift = nodes.get(anchor.id).getBoundingClientRect().top - viewport.top - anchor.offset;
          if (Math.abs(drift) > 0.5) el.scrollTop += drift;
          restoring.found = true;
          lastResult = "restored";
        } else if (!restoring.found && restoring.loads < 12 && now() >= restoring.nextLoad) {
          // Native WhatsApp virtual history is paged at its top edge. Never use
          // an old absolute scrollTop: its coordinate space can be different.
          el.scrollTop = 0;
          restoring.loads++;
          restoring.nextLoad = now() + 800;
          lastResult = "loading-history";
        }
      }
      schedule();
    }
    function onScroll() {
      if (restoring) schedule();
      // A passive listener still blocks the renderer if it reads layout.
      // Coalesce native scroll and mutation bursts; checkpoint() remains
      // synchronous when switching accounts or leaving the page.
      else if (lastResult !== "anchor-unavailable") scheduleCapture();
    }
    function userIntent(event) {
      const el = active?.surface.element;
      if (!el?.isConnected) return;
      const target = event.target;
      const inPane = el.contains(target) || target === el;
      const inComposer = target?.closest?.("#main footer");
      const jumpButton = target?.closest?.('#main button, #main [role="button"], #shardx-quick-scroll-controls, #shardx-history-toolbar');
      if (event.type === "keydown") {
        if (!["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)
          || target?.closest?.('input, textarea, [contenteditable="true"]')) return;
        if (!inPane && !inComposer && target !== doc.body) return;
      } else if (!inPane && !inComposer && !jumpButton) return;
      if (event.type === "pointerdown" && inPane && event.pointerType !== "touch" && target !== el) return;
      if (!restoring && !suspended) {
        // capture() validates the surface once for the whole burst. Ordinary
        // wheel input must not query header identity or computed styles.
        lastResult = "user-controlled";
        scheduleCapture();
        return;
      }
      if (!sameSurface(active.surface, surface())) return;
      stopRestore("user-controlled");
      suspended = false;
      scheduleCapture();
    }
    function scheduleCapture() {
      if (captureTimer || destroyed) return;
      captureTimer = setTimer(() => {
        captureTimer = null;
        if (!destroyed) capture();
      }, 120);
    }
    function unbind() {
      active?.surface.element.removeEventListener("scroll", onScroll);
      observer?.disconnect(); resizeObserver?.disconnect();
      observer = resizeObserver = null;
    }
    function bind() {
      const el = active.surface.element;
      el.addEventListener("scroll", onScroll, { passive: true });
      if (win.MutationObserver) {
        observer = new win.MutationObserver(() => {
          if (restoring) schedule();
          else scheduleCapture();
        });
        observer.observe(el, { childList: true, subtree: true, characterData: true });
      }
      if (win.ResizeObserver) {
        resizeObserver = new win.ResizeObserver(() => { if (restoring) schedule(); });
        resizeObserver.observe(el);
        if (el.firstElementChild) resizeObserver.observe(el.firstElementChild);
      }
    }
    async function refresh(force = false) {
      if (destroyed || doc.hidden) return;
      const next = surface();
      if (!next?.element?.isConnected || !next.token) return;
      const changed = !sameSurface(active?.surface, next);
      if (resolving && sameSurface(resolvingSurface, next) && !force) return resolving;
      if (!changed && !force && now() - resolvedAt < 2500) return;
      // A changing header/root invalidates a pending response immediately.
      const ticket = ++generation;
      if (changed) { suspended = true; stopRestore("resolving"); }
      const task = (async () => {
        let context;
        try { context = await options.resolveContext(next); } catch (_) { return; }
        if (destroyed || ticket !== generation || doc.hidden || !sameSurface(next, surface())) return;
        resolvedAt = now();
        if (!context?.accountId || !context?.conversationId) return;
        const key = JSON.stringify([context.accountId, context.conversationId]);
        if (key.length > 600) return;
        const needsRestore = changed || suspended || active?.key !== key;
        if (active?.key !== key || changed) {
          // Old DOM may already belong to another chat; only persist its last
          // valid snapshot, never measure it under the previous account.
          flush();
          unbind();
          active = { key, surface: next, snapshot: entries.get(key) || null };
          bind();
        }
        suspended = false;
        if (needsRestore && active.snapshot) {
          restoring = { record: active.snapshot, deadline: now() + 12000, found: false, loads: 0, nextLoad: 0 };
          tick();
        } else if (!restoring && needsRestore) {
          lastResult = "new-conversation";
          capture();
        }
      })();
      resolving = task;
      resolvingSurface = next;
      try { await task; } finally { if (resolving === task) resolving = null; }
    }
    function visibility() {
      if (doc.hidden) {
        // hidden layouts may have zero geometry. The last valid scroll snapshot
        // is authoritative; do not measure the hidden page.
        flush(); suspended = true; generation++; stopRestore("hidden");
      } else {
        suspended = true; void refresh(true);
      }
    }
    function beforeNavigation(event) {
      if (!event.target?.closest?.('#pane-side, [data-testid="chat-list"]')) return;
      checkpoint(); suspended = true; generation++; stopRestore("switching");
      setTimer(() => { if (!destroyed) void refresh(true); }, 100);
    }
    function pageHide() { checkpoint(); suspended = true; generation++; }
    function pageShow() { suspended = true; void refresh(true); }
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      doc.addEventListener(type, userIntent, { capture: true, passive: true });
    }
    doc.addEventListener("pointerdown", beforeNavigation, true);
    doc.addEventListener("click", beforeNavigation, true);
    doc.addEventListener("visibilitychange", visibility);
    win.addEventListener("pagehide", pageHide);
    win.addEventListener("pageshow", pageShow);
    function destroy() {
      checkpoint(); destroyed = true; generation++; unbind();
      if (timer) clearTimer(timer);
      if (captureTimer) clearTimer(captureTimer);
      for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) doc.removeEventListener(type, userIntent, true);
      doc.removeEventListener("pointerdown", beforeNavigation, true);
      doc.removeEventListener("click", beforeNavigation, true);
      doc.removeEventListener("visibilitychange", visibility);
      win.removeEventListener("pagehide", pageHide);
      win.removeEventListener("pageshow", pageShow);
    }
    return { refresh, checkpoint, destroy, status: () => ({ result: lastResult, restoring: Boolean(restoring), count: entries.size }) };
  }
  return { create };
});
