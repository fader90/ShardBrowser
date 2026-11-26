"use strict";
const byId = id => document.getElementById(id);
let scheduled = 0;
let snapshot = null;
let refreshing = false;
function send(message) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("提醒扩展响应超时，请重新启动浏览器")), 12000);
    chrome.runtime.sendMessage(message, response => {
      clearTimeout(timeout);
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else if (!response?.ok) reject(new Error(response?.error || "提醒扩展未接受请求"));
      else resolve(response);
    });
  });
}
function render(result) {
  snapshot = result;
  const native = result.native || {};
  const disconnected = result.service?.ok === false;
  byId("service").textContent = disconnected ? result.service.error : "连接正常";
  byId("native").textContent = disconnected ? "尚未检查：请先恢复本地服务连接"
    : native.error || (native.applied ? "已应用到目标浏览器" : native.nativeReady ? "浏览器已连接，等待本次更新回执" : "尚未收到浏览器原生回执");
  byId("pid").textContent = native.pid || "—";
  byId("counts").textContent = `${native.requestedCount ?? "—"} / ${native.appliedCount ?? "—"}`;
  byId("windows").textContent = disconnected ? "尚未连接"
    : native.platform === "macos" ? "macOS Dock 图标通道；送达状态以浏览器原生回执为准"
      : native.platform === "windows" || native.windowCount > 0
        ? `${native.windowCount ?? 0} 个窗口（最小化 ${native.minimizedWindows ?? 0}）；旧覆盖层清理成功 ${native.overlayApplied ?? 0}，失败 ${native.overlayFailed ?? 0}；闪烁请求 ${native.flashRequests ?? 0}`
        : "当前平台尚无窗口回执";
  byId("notification-permission").textContent = disconnected ? "尚未检查" : result.notificationPermission || "不可用";
  const tabs = result.tabStates || [];
  byId("tab-states").textContent = `${tabs.length} 个 WhatsApp 标签；冻结 ${tabs.filter(tab => tab.frozen).length}，已丢弃 ${tabs.filter(tab => tab.discarded).length}`;
  byId("notification").textContent = result.notification?.ok
    ? `系统已接受最近一次弹窗请求（${new Date(result.notification.at).toLocaleTimeString()}）；请观察横幅，勿扰模式可能只保留通知中心记录`
    : result.notification?.error ? `弹窗请求失败：${result.notification.error}` : "尚未触发新未读消息";
  if (!scheduled) byId("test-state").textContent = result.test
    ? disconnected || result.delivery?.ok === false
      ? "模拟未送达：恢复连接后，请重新点击“显示数字”。"
      : `模拟中：${result.test.unread} 条，${Math.max(0, Math.ceil((result.test.expiresAt - Date.now()) / 1000))} 秒后恢复真实数`
    : disconnected ? "提醒通道未连接，图标数字暂不更新。" : "真实模式：模拟未运行";
  const latest = (result.reports || []).sort((a, b) => b.observedAt - a.observedAt)[0];
  byId("whatsapp").textContent = !latest ? "尚未检测到 WhatsApp 页面。独立模拟仍可使用。"
    : !latest.available ? "已检测到 WhatsApp 页面，未读列表尚未就绪（可能尚未登录）。独立模拟仍可使用。"
    : Date.now() - latest.at >= 120000 ? "页面最近一次报告较旧；浏览器后台巡检仍会读取活动标签页标题并保留未读数。"
    : `页面报告未读数：${result.realUnread}；来源：${latest.source}；最近检测：${new Date(latest.at).toLocaleTimeString()}。真实收消息验证仍需观察新消息到达后的变化。`;
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try { render(await send({ type: "shardx-diagnostics" })); byId("error").textContent = ""; }
  catch (error) { byId("error").textContent = error.message; }
  finally { refreshing = false; }
}
function cancelScheduled() { clearTimeout(scheduled); scheduled = 0; }
async function apply(unread) {
  try { render(await send({ type: "shardx-test", unread })); byId("error").textContent = ""; }
  catch (error) { byId("error").textContent = error.message; }
}
function schedule(increase) {
  cancelScheduled();
  const value = byId("count").valueAsNumber;
  if (!Number.isInteger(value) || value < 0 || value > 9999) {
    byId("error").textContent = "请输入 0 到 9999 的整数"; return;
  }
  const unread = increase ? Math.min(9999, Math.max(value, snapshot?.native?.requestedCount || 0) + 1) : value;
  byId("count").value = unread;
  if (!byId("delay").checked) { apply(unread); return; }
  byId("test-state").textContent = "5 秒后模拟，请切换到其他应用并观察浏览器图标…";
  scheduled = setTimeout(() => { scheduled = 0; apply(unread); }, 5000);
}
byId("apply").addEventListener("click", () => schedule(false));
byId("increase").addEventListener("click", () => schedule(true));
byId("clear").addEventListener("click", () => { cancelScheduled(); apply(0); });
byId("stop").addEventListener("click", async () => {
  cancelScheduled();
  try { render(await send({ type: "shardx-test-stop" })); }
  catch (error) { byId("error").textContent = error.message; }
});
refresh();
setInterval(refresh, 2000);
