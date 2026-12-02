import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "./probe-macos-layer-bridge.mjs";

const engine = path.resolve(process.argv[2]);
const output = path.resolve(process.argv[3]);
const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
await mkdir(output, { recursive: false });
const bridge = path.join(output, "bridge.dylib");
const built = spawnSync("clang", ["-dynamiclib", "-DLAYER_BRIDGE_OBSERVER", "-fobjc-arc",
  "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations", "-framework", "AppKit",
  "-framework", "QuartzCore", "-framework", "ImageIO",
  process.env.NATIVE_BRIDGE_SOURCE ?? path.join(root, "scripts/native-host/probe-macos-layer-bridge.m"), "-o", bridge], { encoding: "utf8" });
assert.equal(built.status, 0, built.stderr);
assert.equal(spawnSync("codesign", ["--force", "--sign", "-", bridge]).status, 0);
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end("<!doctype html><title>Native popup regression</title><textarea>original draft</textarea><script>window.instance=crypto.randomUUID()</script>");
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}`;
const udd = path.join(output, "user-data");
const snapshot = path.join(output, "source.json");
const extension = path.join(root, "src-tauri/browser-extension/shardx-native-workspace");
const proc = spawn(engine, [`--user-data-dir=${udd}`, "--no-first-run", "--headless=new",
  "--remote-debugging-port=0", "--disable-component-update", "--force-renderer-accessibility",
  `--load-extension=${extension}`, `--disable-extensions-except=${extension}`, url], {
  env: { ...process.env, DYLD_INSERT_LIBRARIES: bridge, SHARDX_LAYER_BRIDGE_SNAPSHOT: snapshot,
    SHARDX_LAYER_BRIDGE_PROFILE: "popup-regression", SHARDX_LAYER_BRIDGE_SESSION: "test",
    SHARDX_LAYER_BRIDGE_WINDOWLESS: "1", SHARDX_LAYER_BRIDGE_NO_ACK: "1" },
  stdio: ["ignore", "ignore", "pipe"]
});
const report = { passed: false, checks: [] };
let engineLog = "";
proc.stderr.on("data", data => { engineLog += data; });
const sockets = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(callback, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await callback().catch(() => null);
    if (value) return value;
    await pause(50);
  }
  throw Error(`timeout: ${label}`);
}
let port;
const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
async function connect(target) {
  const socket = await Cdp.connect(target.webSocketDebuggerUrl);
  sockets.push(socket);
  return socket;
}
try {
  port = await wait(async () => Number((await readFile(path.join(udd, "DevToolsActivePort"), "utf8")).split("\n")[0]), "debugging");
  const page = await wait(async () => (await targets()).find(t => t.type === "page" && t.url.startsWith(url)), "page");
  const opener = await connect(page);
  const instance = await wait(() => opener.evaluate("window.instance"), "opener loaded");
  const worker = await connect(await wait(async () => (await targets()).find(t => t.type === "service_worker"), "extension worker"));
  const evaluateWorker = async expression => {
    const result = await worker.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    assert(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const windows = () => evaluateWorker("chrome.windows.getAll({populate:true}).then(w=>w.map(x=>({id:x.id,type:x.type,tabs:x.tabs.map(t=>({id:t.id,url:t.url,active:t.active}))})))");
  report.stage = "opening-popup";
  await opener.call("Runtime.evaluate", { expression: `window.popup=window.open('${url}/popup','native-popup','popup,width=600,height=450');`, userGesture: true });
  const popupTarget = await wait(async () => (await targets()).find(t => t.url === `${url}/popup`), "popup target");
  const popup = await connect(popupTarget);
  report.stage = "popup-connected";
  const popupInstance = await wait(() => popup.evaluate("window.instance"), "popup loaded");
  const consolidated = await wait(async () => { const w = await windows(); return w.length === 1 && w[0].tabs.length === 2 && w; }, "consolidated popup");
  assert.equal(await popup.evaluate("instance"), popupInstance);
  assert.equal(await popup.evaluate("!!window.opener && window.opener.instance"), instance);
  assert.equal(await opener.evaluate("instance"), instance);
  assert.equal(await opener.evaluate("document.querySelector('textarea').value"), "original draft");
  assert.equal(await popup.evaluate("document.visibilityState"), "visible");
  assert.equal(await opener.evaluate("document.visibilityState"), "hidden");
  const descriptor = JSON.parse(await readFile(snapshot, "utf8"));
  assert.equal(descriptor.currentSourceWindowId, -1);
  assert(descriptor.nativeWindows.filter(w => w.hasWebContent).every(w => w.id === -1));
  report.popup = { targetId: popupTarget.id, instance: popupInstance, windows: consolidated, nativeWindows: descriptor.nativeWindows };
  report.checks.push("popup merged; target, page instance, opener and draft preserved; one visible tab; all web windows -1");
  // A second normal window models restored/multi-window sessions.
  await evaluateWorker(`chrome.windows.create({url:'${url}/second',type:'normal',focused:false})`);
  const mergedAgain = await wait(async () => { const w = await windows(); return w.length === 1 && w[0].tabs.length === 3 && w; }, "normal window consolidation");
  report.normalWindow = mergedAgain;
  report.checks.push("additional normal window merged into existing primary window");
  await popup.call("Runtime.evaluate", { expression: "window.close()" }).catch(() => {});
  await wait(async () => !(await targets()).some(t => t.id === popupTarget.id), "popup close");
  assert.equal(await opener.evaluate("instance"), instance);
  report.checks.push("script-created popup closes without closing opener");
  report.passed = true;
  console.log("NATIVE_POPUP_TARGET_OPENER_STATE_VISIBILITY_WINDOW_PASS");
} catch (error) {
  report.error = error.stack;
  throw error;
} finally {
  for (const socket of sockets) socket.socket.close();
  if (proc.exitCode === null && proc.signalCode === null) {
    proc.kill("SIGTERM");
    await new Promise(resolve => proc.once("exit", resolve));
  }
  server.close();
  await writeFile(path.join(output, "REPORT.json"), JSON.stringify(report, null, 2) + "\n");
  await writeFile(path.join(output, "engine.log"), engineLog);
}
