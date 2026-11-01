"use strict";

(() => {
  if (globalThis.__shardxUnreadMonitor) return;
  globalThis.__shardxUnreadMonitor = true;

  const rowSelector = '[role="listitem"], [data-testid="cell-frame-container"]';
  let observedPane = null;
  let observer = null;
  let lastCount = -1;
  let lastSentAt = 0;
  let scanTimer = 0;

  function visible(node) {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function unreadCount() {
    const pane = document.querySelector("#pane-side") || document.querySelector("#side");
    if (!pane) return 0;

    const markers = [...pane.querySelectorAll('[aria-label*="unread" i], [aria-label*="未读"], [data-testid*="unread" i]')]
      .map(marker => {
        const label = `${marker.getAttribute("aria-label") || ""} ${marker.textContent || ""}`.trim();
        return { row: marker.closest(rowSelector) || marker, label, visible: visible(marker) };
      });
    return globalThis.ShardXUnreadCount.countUnreadMarkers(markers);
  }

  function report() {
    const count = unreadCount();
    if (count === lastCount && Date.now() - lastSentAt < 10000) return;
    lastCount = count;
    lastSentAt = Date.now();
    try {
      chrome.runtime.sendMessage({ type: "shardx-whatsapp-unread", unread: count });
    } catch (_) {}
  }

  function scheduleReport() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(report, 180);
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
