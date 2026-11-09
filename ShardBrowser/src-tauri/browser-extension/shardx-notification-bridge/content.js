"use strict";

(() => {
  if (globalThis.__shardxUnreadMonitor) return;
  globalThis.__shardxUnreadMonitor = true;

  const rowSelector = '[role="row"], [role="listitem"], [data-testid="cell-frame-container"]';
  let observedPane = null;
  let observer = null;
  let lastSentCount = -1;
  let lastAttemptAt = 0;
  let reportInFlight = false;
  let scanTimer = 0;
  let retryTimer = 0;
  let reportGeneration = 0;
  let retryPending = false;
  let countSource = "unavailable";

  function visible(node) {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function unreadCount() {
    const pane = document.querySelector("#pane-side") || document.querySelector("#side");
    const titleCount = globalThis.ShardXUnreadCount.titleUnreadCount(document.title);
    countSource = pane ? (titleCount ? "title+sidebar" : "sidebar") : (titleCount ? "title" : "unavailable");
    if (!pane) return titleCount || null;

    const markers = [...pane.querySelectorAll('[aria-label*="unread" i], [aria-label*="未读"], [data-testid*="unread" i]')]
      .map(marker => {
        const label = `${marker.getAttribute("aria-label") || ""} ${marker.textContent || ""}`.trim();
        return { row: marker.closest(rowSelector) || marker, label, visible: visible(marker) };
      });
    // WhatsApp virtualizes the sidebar: off-screen chats may not have DOM rows.
    return Math.max(titleCount, globalThis.ShardXUnreadCount.countUnreadMarkers(markers));
  }

  function report() {
    const count = unreadCount();
    const now = Date.now();
    if (reportInFlight || (!retryPending && count === lastSentCount && now - lastAttemptAt < 10000)) return;
    lastAttemptAt = now;
    reportInFlight = true;
    const generation = ++reportGeneration;
    const finish = response => {
      if (generation !== reportGeneration) return;
      clearTimeout(retryTimer);
      reportGeneration++;
      reportInFlight = false;
      if (!response?.ok) {
        retryPending = true;
        retryTimer = setTimeout(scheduleReport, 1000);
        return;
      }
      retryPending = false;
      lastSentCount = count;
      if (unreadCount() !== count) scheduleReport();
    };
    // A hung fetch/service worker must not block all later unread changes.
    retryTimer = setTimeout(() => finish({ ok: false }), 7000);
    try {
      chrome.runtime.sendMessage({ type: "shardx-whatsapp-unread", unread: count, source: countSource }, response => {
        const failed = Boolean(chrome.runtime.lastError);
        finish(failed ? { ok: false } : response);
      });
    } catch (_) {
      finish({ ok: false });
    }
  }

  function scheduleReport() {
    // Repeated mutations must not postpone a report forever.
    if (scanTimer) return;
    scanTimer = setTimeout(() => { scanTimer = 0; report(); }, 180);
  }

  function observePane() {
    const pane = document.querySelector("#pane-side") || document.querySelector("#side");
    if (pane === observedPane) return;
    observer?.disconnect();
    observedPane = pane;
    if (pane) {
      observer = new MutationObserver(scheduleReport);
      observer.observe(pane, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true,
      });
      report();
    }
  }

  observePane();
  setInterval(() => {
    observePane();
    report();
  }, 2000);
})();
