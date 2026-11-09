import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
const [root, expectedPid] = process.argv.slice(2);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(work, message, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const value = await work(); if (value) return value; } catch {}
    await pause(100);
  }
  throw new Error(message);
}
const port = await until(async () => Number((await fs.readFile(path.join(root, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 'Chromium did not start');
const targets = () => fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
async function isNotificationBridge(target) {
  const probe = new WebSocket(target.webSocketDebuggerUrl);
  return new Promise(resolve => {
    const timeout = setTimeout(() => { probe.close(); resolve(false); }, 2000);
    probe.onopen = () => probe.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
      expression: 'Boolean(globalThis.SHARDX_NOTIFICATION_SETTINGS?.enabled)', returnByValue: true,
    } }));
    probe.onerror = () => { clearTimeout(timeout); resolve(false); };
    probe.onmessage = event => {
      const result = JSON.parse(event.data);
      if (result.id !== 1) return;
      clearTimeout(timeout); probe.close(); resolve(result.result?.result?.value === true);
    };
  });
}
const worker = await until(async () => {
  for (const target of (await targets()).filter(target => target.type === 'service_worker')) {
    if (await isNotificationBridge(target)) return target;
  }
}, 'Notification extension did not load');
const extensionOrigin = new URL(worker.url).origin === 'null' ? worker.url.slice(0, worker.url.lastIndexOf('/')) : new URL(worker.url).origin;
const diagnostics = `${extensionOrigin}/diagnostics.html`;
const target = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(diagnostics)}`, { method: 'PUT' }).then(response => response.json());
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let sequence = 0;
const pending = new Map();
socket.onmessage = event => {
  const result = JSON.parse(event.data);
  if (!result.id) return;
  const callbacks = pending.get(result.id);
  if (!callbacks) return;
  pending.delete(result.id);
  if (result.error) callbacks.reject(new Error(JSON.stringify(result.error))); else callbacks.resolve(result.result);
};
function cdp(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
try {
  await until(() => evaluate('document.getElementById("counts")?.textContent.includes("/")'), 'Diagnostics page did not render');
  assert.match(await evaluate('document.getElementById("whatsapp").textContent'), /尚未检测到/);
  await evaluate('document.getElementById("delay").checked = false; document.getElementById("count").value = 3; document.getElementById("apply").click()');
  await until(() => evaluate('document.getElementById("counts").textContent === "3 / 3"'), 'Simulation count did not reach native browser');
  assert.equal(String(await evaluate('document.getElementById("pid").textContent')), expectedPid);
  assert.match(await evaluate('document.getElementById("native").textContent'), /已应用/);
  await pause(1700);
  const screenshot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  await fs.writeFile(path.join(root, 'diagnostics.png'), Buffer.from(screenshot.data, 'base64'));
  await evaluate('document.getElementById("increase").click()');
  await until(() => evaluate('document.getElementById("counts").textContent === "4 / 4"'), 'Increment did not reach native browser');
  await evaluate('document.getElementById("clear").click()');
  await until(() => evaluate('document.getElementById("counts").textContent === "0 / 0"'), 'Clear did not reach native browser');
  await evaluate('document.getElementById("stop").click()');
  await until(() => evaluate('document.getElementById("test-state").textContent.includes("真实模式")'), 'Stop did not restore real mode');
  const result = { result: 'PASS', flow: 'diagnostics UI → extension → production HTTP API → browser native module', counts: [3, 4, 0], pid: Number(expectedPid), whatsappLogin: false, screenshot: path.join(root, 'diagnostics.png') };
  await fs.writeFile(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(JSON.stringify({ target: diagnostics, page: await evaluate("document.body.innerText"), targets: await targets() }));
  throw error;
} finally { socket.close(); }
