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
const TEST_ALARM = "shardx-unread-test-end";
function realCount(tabs) {
  return Math.max(0, ...Object.values(tabs).filter(report => Date.now() - report.at < REPORT_TTL)
    .map(report => report.unread || 0));
}
async function state() {
  return { unreadTabs: {}, test: null, delivery: null, ...await chrome.storage.session.get(null) };
}
async function request(route, unread = 0) {
  const settings = globalThis.SHARDX_NOTIFICATION_SETTINGS;
  if (!settings?.enabled) throw new Error("请从新版 niuniu 启动浏览器后再自检");
  const response = await fetch(`http://127.0.0.1:${settings.port}/notification/${route}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ profile_id: settings.profileId, token: settings.token, unread }),
  });
  if (!response.ok) throw new Error(`本地提醒服务返回 ${response.status}，请重新启动此浏览器`);
  const result = await response.json();
  if (!result.ok) throw new Error("本地提醒服务未接受更新");
  return result;
}
async function deliver(current) {
  if (current.test && current.test.expiresAt <= Date.now()) current.test = null;
  const unread = current.test ? current.test.unread : realCount(current.unreadTabs);
  let delivery;
  try {
    const result = await request("unread", unread);
    delivery = { ok: true, at: Date.now(), unread, browser: result.browser };
  } catch (error) {
    delivery = { ok: false, at: Date.now(), unread, error: String(error.message || error) };
  }
  await chrome.storage.session.set({ unreadTabs: current.unreadTabs, test: current.test, delivery });
  return delivery;
}
async function diagnostics() {
  let current = await state();
  if (current.test && current.test.expiresAt <= Date.now()) {
    await deliver(current);
    current = await state();
  }
  let native;
  try { native = (await request("status")).browser; }
  catch (error) { native = { error: String(error.message || error), nativeReady: false, applied: false }; }
  return { ok: true, realUnread: realCount(current.unreadTabs), reports: Object.values(current.unreadTabs),
    test: current.test, delivery: current.delivery, native };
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
  if (change.url && !change.url.startsWith("https://web.whatsapp.com/")) removeTab(tabId);
});
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL("diagnostics.html") }));
