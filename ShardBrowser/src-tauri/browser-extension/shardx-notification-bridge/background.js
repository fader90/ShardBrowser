"use strict";
importScripts("settings.js");

let deliveries = Promise.resolve();
function enqueue(work) {
  const result = deliveries.then(work);
  deliveries = result.catch(() => {});
  return result;
}
// Background Chromium tabs may throttle heartbeat timers to one minute.
const REPORT_TTL = 120000;
const HEARTBEAT_ALARM = "shardx-notification-heartbeat";
const TEST_ALARM = "shardx-unread-test-end";
const UPDATE_CHECK_ALARM = "shardx-extension-update-check";
async function reloadIfBundleChanged() {
  try {
    const response = await fetch(chrome.runtime.getURL("bundle-version.txt"), { cache: "no-store" });
    if (!response.ok) return;
    const installed = chrome.runtime.getManifest().version;
    const onDisk = (await response.text()).trim();
    if (typeof onDisk === "string" && onDisk !== installed) chrome.runtime.reload();
  } catch {
    // The extension remains usable if the local bundle cannot be checked.
  }
}
chrome.alarms.create(UPDATE_CHECK_ALARM, { periodInMinutes: 1 });
chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 1 });
void reloadIfBundleChanged();
function realCount(tabs) {
  return Math.max(0, ...Object.values(tabs)
    .map(report => report.unread || 0));
}
async function state() {
  return { unreadTabs: {}, test: null, delivery: null, notification: null, ...await chrome.storage.session.get(null) };
}
const RECONNECT_HELP = "请打开 niuniu，关闭当前浏览器窗口，再从 niuniu 启动此配置。";
function channelError(code, message) {
  return Object.assign(new Error(message), { code });
}
async function request(route, unread = 0) {
  // Settings scripts can be cached across browser/launcher restarts. Never use
  // a cached ephemeral port or token for the local delivery channel.
  const config = await fetch(chrome.runtime.getURL("connection.json"), { cache: "no-store" });
  if (!config.ok) throw channelError("not_configured", "提醒连接配置读取失败。" + RECONNECT_HELP);
  const settings = await config.json();
  if (!settings?.enabled) throw channelError("not_configured", "提醒连接尚未配置。" + RECONNECT_HELP);
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${settings.port}/notification/${route}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ profile_id: settings.profileId, token: settings.token, unread }),
    });
  } catch {
    throw channelError("launcher_unreachable", "本地提醒服务未连接；niuniu 可能已退出或重启，或连接暂时中断。" + RECONNECT_HELP);
  }
  if (response.status === 401) throw channelError("session_expired", "提醒连接已失效，启动器可能已重启。" + RECONNECT_HELP);
  if (!response.ok) throw new Error(`本地提醒服务返回 ${response.status}，请重新启动此浏览器`);
  const result = await response.json();
  if (!result.ok) throw new Error("本地提醒服务未接受更新");
  return result;
}
async function notify(current, unread) {
  // Keep the existing macOS web-notification behavior unchanged.
  if (globalThis.SHARDX_NOTIFICATION_SETTINGS?.systemNotifications !== true) return;
  const previous = current.notification?.unread || 0;
  if (unread <= previous) {
    if (unread < previous) {
      current.notification = { ...current.notification, unread };
      if (unread === 0) {
        try { await chrome.notifications?.clear?.("shardx-whatsapp-unread"); } catch {}
      }
    }
    return;
  }
  try {
    if (!chrome.notifications?.create) throw new Error("浏览器内核未提供系统通知接口");
    const permission = await chrome.notifications.getPermissionLevel();
    if (permission !== "granted") throw new Error("浏览器系统通知权限已关闭");
    // A single ID replaces this profile's previous banner rather than leaving
    // unbounded duplicates in Notification Center. Profiles have separate stores.
    const id = await chrome.notifications.create("shardx-whatsapp-unread", {
      type: "basic", iconUrl: chrome.runtime.getURL("notification-icon.png"),
      title: current.test ? "浏览器提醒自检" : "WhatsApp 新消息", message: `${unread} 条未读消息，请查看浏览器窗口`,
      priority: 2, requireInteraction: false, silent: false,
    });
    current.notification = { ok: true, unread, at: Date.now(), permission, id };
  } catch (error) {
    // Do not advance the successful count: the next alarm retries independently
    // of the taskbar channel, even when a content renderer is frozen.
    current.notification = { ok: false, unread: previous, requestedCount: unread,
      at: Date.now(), error: String(error?.message || error) };
  }
}
async function deliver(current) {
  if (current.test && current.test.expiresAt <= Date.now()) current.test = null;
  const unread = current.test ? current.test.unread : realCount(current.unreadTabs);
  await notify(current, unread);
  let delivery;
  try {
    const result = await request("unread", unread);
    delivery = { ok: true, at: Date.now(), unread, browser: result.browser };
  } catch (error) {
    delivery = { ok: false, at: Date.now(), unread, code: error.code || "service_error", error: String(error.message || error) };
  }
  await chrome.storage.session.set({ unreadTabs: current.unreadTabs, test: current.test, delivery,
    notification: current.notification });
  return delivery;
}
async function synchronizeTabs(current) {
  // Browser-process events keep working when minimized content renderers are
  // throttled. Retain a last known number until a tab closes/navigates or sends 0.
  const tabs = await chrome.tabs.query({ url: "https://web.whatsapp.com/*" });
  const live = new Set(tabs.map(tab => String(tab.id)));
  for (const id of Object.keys(current.unreadTabs)) if (!live.has(id)) delete current.unreadTabs[id];
  for (const tab of tabs) {
    if (!Number.isInteger(tab.id)) continue;
    await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    const old = current.unreadTabs[tab.id];
    const match = String(tab.title || "").match(/^\s*\((\d[\d,.]*)\)\s*WhatsApp\b/i);
    if (!match && old?.source === "tab-title" && /^\s*WhatsApp\s*$/i.test(tab.title || "")) {
      current.unreadTabs[tab.id] = { ...old, unread: 0, at: Date.now(), observedAt: Date.now() };
    }
    if (match) current.unreadTabs[tab.id] = { ...old,
      unread: Math.min(9999, Number(match[1].replace(/\D/g, "")) || 0), at: Date.now(),
      observedAt: Date.now(), available: true, source: "tab-title" };
  }
}
async function diagnostics() {
  let current = await state();
  if (current.test && current.test.expiresAt <= Date.now()) {
    await deliver(current);
    current = await state();
  }
  let native, service;
  let notificationPermission = "unavailable";
  try { notificationPermission = await chrome.notifications.getPermissionLevel(); } catch {}
  let tabStates = [];
  try {
    tabStates = (await chrome.tabs.query({ url: "https://web.whatsapp.com/*" }))
      .map(tab => ({ id: tab.id, windowId: tab.windowId, discarded: Boolean(tab.discarded),
        frozen: Boolean(tab.frozen), autoDiscardable: tab.autoDiscardable, status: tab.status }));
  } catch {}
  try {
    native = (await request("status")).browser;
    service = { ok: true };
  } catch (error) {
    service = { ok: false, code: error.code || "service_error", error: String(error.message || error) };
    native = { unavailable: true, nativeReady: false, applied: false };
  }
  return { ok: true, realUnread: realCount(current.unreadTabs), reports: Object.values(current.unreadTabs),
    test: current.test, delivery: current.delivery, service, native, notification: current.notification,
    notificationPermission, tabStates, stale: Object.values(current.unreadTabs).some(report => Date.now() - report.at >= REPORT_TTL) };
}
function isDiagnostics(sender) {
  return sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL("diagnostics.html");
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;
  if (type === "shardx-whatsapp-unread") {
    const unread = message.unread;
    if (!sender.url?.startsWith("https://web.whatsapp.com/") || !Number.isInteger(sender.tab?.id)
        || !(unread === null || Number.isInteger(unread) && unread >= 0 && unread <= 9999)) {
      sendResponse({ ok: false }); return false;
    }
    enqueue(async () => {
      const current = await state();
      const old = current.unreadTabs[sender.tab.id];
      current.unreadTabs[sender.tab.id] = { unread: unread ?? old?.unread ?? 0,
        at: unread === null ? old?.at || 0 : Date.now(), observedAt: Date.now(),
        available: unread !== null, source: ["title+sidebar", "sidebar", "title"].includes(message.source) ? message.source : "unavailable" };
      return deliver(current);
    }).then(sendResponse).catch(error => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (!["shardx-diagnostics", "shardx-test", "shardx-test-stop"].includes(type)) return false;
  if (!isDiagnostics(sender)) { sendResponse({ ok: false }); return false; }
  enqueue(async () => {
    if (type === "shardx-diagnostics") return diagnostics();
    const current = await state();
    if (type === "shardx-test") {
      if (!Number.isInteger(message.unread) || message.unread < 0 || message.unread > 9999) return { ok: false };
      current.test = { unread: message.unread, expiresAt: Date.now() + 60000 };
      await chrome.alarms.create(TEST_ALARM, { when: current.test.expiresAt });
    } else {
      current.test = null;
      await chrome.alarms.clear(TEST_ALARM);
    }
    await deliver(current);
    return diagnostics();
  }).then(sendResponse).catch(error => sendResponse({ ok: false, error: String(error) }));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === UPDATE_CHECK_ALARM) {
    void reloadIfBundleChanged();
    return;
  }
  if (alarm.name === HEARTBEAT_ALARM) {
    enqueue(async () => { const current = await state(); await synchronizeTabs(current); return deliver(current); }).catch(() => {});
    return;
  }
  if (alarm.name !== TEST_ALARM) return;
  enqueue(async () => { const current = await state(); current.test = null; return deliver(current); }).catch(() => {});
});
function removeTab(tabId) {
  enqueue(async () => {
    const current = await state();
    if (!(tabId in current.unreadTabs)) return;
    delete current.unreadTabs[tabId];
    return deliver(current);
  }).catch(() => {});
}
chrome.tabs.onRemoved.addListener(removeTab);
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url && !change.url.startsWith("https://web.whatsapp.com/")) { removeTab(tabId); return; }
  if (change.title || change.status === "complete") {
    enqueue(async () => { const current = await state(); await synchronizeTabs(current); return deliver(current); }).catch(() => {});
  }
});
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL("diagnostics.html") }));

// Rebuild alarms and re-deliver persisted state after an MV3 worker restart.
enqueue(async () => { const current = await state(); await synchronizeTabs(current); return deliver(current); }).catch(() => {});
chrome.notifications?.onClicked?.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: "https://web.whatsapp.com/*" });
  const tab = tabs[0];
  if (!tab) return;
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
});
