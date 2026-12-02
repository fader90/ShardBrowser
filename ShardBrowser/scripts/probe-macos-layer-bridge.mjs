import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, open, realpath, copyFile, chmod } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inventoryTree, hashFile, isWithin, PINNED_ENGINE } from "./lib/native-host-probe.mjs";

const source = fileURLToPath(new URL("./native-host/probe-macos-layer-bridge.m", import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const json = async file => JSON.parse(await readFile(file, "utf8"));

export function parseLayerArgs(args) {
  if (args.length === 1 && args[0] === "--help") return { help: true };
  const result = { cycles: 10, retire: false, capture: true };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (seen.has(flag)) throw new Error(`Duplicate option: ${flag}`);
    seen.add(flag);
    if (flag === "--retire-source-windows") result.retire = true;
    else if (flag === "--windowless") result.windowless = true;
    else if (flag === "--embedded") result.embedded = true;
    else if (flag === "--initial-blank") result.initialBlank = true;
    else if (flag === "--no-capture") result.capture = false;
    else if (["--engine-lock", "--output", "--cycles"].includes(flag)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`Missing value: ${flag}`);
      result[flag === "--engine-lock" ? "lock" : flag.slice(2)] = value;
    } else throw new Error(`Unknown option: ${flag}`);
  }
  result.cycles = Number(result.cycles);
  if (!Number.isInteger(result.cycles) || result.cycles < 2 || result.cycles > 10) {
    throw new Error("--cycles must be an integer between 2 and 10");
  }
  if (!result.lock || !result.output) throw new Error("Required: --engine-lock FILE --output NEW_DIRECTORY");
  if (result.windowless && result.retire) throw new Error("--windowless does not create source main windows to retire");
  return result;
}

export function validateLayerBinding(request, snapshot, now = Date.now()) {
  return Number.isSafeInteger(request?.pid) && request.pid > 0 && request.pid === snapshot?.pid
    && typeof request.session === "string" && request.session.length > 0 && request.session === snapshot.session
    && ["A", "B"].includes(request.profile) && request.profile === snapshot.profile
    && request.generation === 1 && snapshot.generation === 1
    && Number.isInteger(snapshot.contextId) && snapshot.contextId > 0 && snapshot.contextId <= 0xffffffff
    && Number.isFinite(snapshot.timestamp) && Math.abs(snapshot.timestamp - now) <= 2000
    && Array.isArray(snapshot.viewport) && snapshot.viewport.length === 4
    && snapshot.viewport.every(Number.isFinite) && snapshot.viewport[2] > 0 && snapshot.viewport[3] > 0;
}

export function isHeartbeatExpiryDetach(state, expectedSequence) {
  return state?.sequence === expectedSequence
    && state.appliedSequence === 0
    && state.sourcePid === 0
    && state.contextId === 0
    && state.nativeLayerAttached === false;
}

export function assessLayerBridge(report) {
  const cycles = report.cycles ?? [];
  const sources = report.sources ?? [];
  const ids = new Set(sources.map(s => s.pid));
  const isInputHelper = window => window.nativeClass === "TUINSWindow" && window.hasWebContent === false;
  const browserFramesIn = inventory => (inventory ?? []).filter(w => ids.has(w.pid) && !isInputHelper(w)
    && (sources.some(s => s.pid === w.pid && s.sourceWindowId === w.id)
      || (w.layer === 0 && Number(w.bounds?.Width) >= 300 && Number(w.bounds?.Height) >= 200)));
  const browserFrames = browserFramesIn(report.inventory);
  const completeCycles = cycles.length > 0 && cycles.every((cycle, i) => {
    const expected = sources.find(s => s.profile === (i % 2 ? "B" : "A"));
    return expected && cycle.profile === expected.profile && cycle.sourcePid === expected.pid
      && cycle.session === expected.session && cycle.contextId === expected.contextId && cycle.nativeLayerAttached === true
      && cycle.targetId === expected.targetId
      && cycle.appliedSequence === cycle.sequence && cycle.sequence === i + 1 + (report.selectionSequenceBase ?? 0);
  });
  const pixels = cycles.length > 0 && cycles.every(c =>
    c.image?.samples > 0 && c.image[c.profile] / c.image.samples > 0.25);
  return {
    distinctProfileProcesses: sources.length === 2 && ids.size === 2,
    nativeLayerRebinds: completeCycles ? cycles.length : 0,
    compositorPixelsVerified: completeCycles && pixels,
    liveFrameUpdatesVerified: completeCycles && sources.every(source => {
      const hashes = cycles.filter(c => c.profile === source.profile).map(c => c.image?.pixelDigest).filter(Boolean);
      return new Set(hashes).size > 1;
    }),
    nativeTextMethodsPassed: (report.nativeInput ?? []).length >= 4 && report.nativeInput.every(r => r.passed),
    staleHostRejected: report.staleHostRejected === true,
    sourceRestorationPassed: (report.restoration ?? []).length === 2 && report.restoration.every(r => r.passed),
    restoredWindowPixelsVerified: (report.restoration ?? []).length === 2 && report.restoration.every(r =>
      r.image?.samples > 0 && r.image[r.profile] / r.image.samples > 0.25),
    sourceHeartbeatExpiryDetaches: report.heartbeatExpiry?.passed === true,
    sourceHeartbeatRecoveryPassed: report.heartbeatRecovery?.passed === true,
    hostRoutedInputPassed: sources.length === 2 && sources.every(source =>
      source.nativeClick?.dispatch?.sourcePid === source.pid && source.nativeClick?.ack?.succeeded === true),
    nativeScrollPassed: (report.nativeScroll ?? []).length === 2 && report.nativeScroll.every(result => result.passed === true),
    sourceMainWindowsUnallocated: report.windowlessRequested === true && completeCycles && cycles.every(cycle =>
      cycle.sourceSnapshots?.length === 2 && cycle.sourceSnapshots.every(source =>
        ids.has(source.pid) && source.currentSourceWindowId === -1
        && source.nativeWindows.every(window => window.class !== "BrowserNativeWidgetWindow" || window.id === -1))),
    viewportSizeSynchronized: completeCycles && cycles.every(cycle => {
      const source = cycle.sourceSnapshots?.find(source => source.pid === cycle.sourcePid);
      return source && Math.abs(source.viewport[2] - cycle.contentWidth) <= 1
        && Math.abs(source.viewport[3] - cycle.contentHeight) <= 1;
    }),
    cookieLocalStorageIsolationPassed: sources.length === 2 && sources.every(s =>
      s.baselinePage?.initialStorage === null && s.baselinePage.initialCookie === ""
      && s.baselinePage.storage === s.profile && s.baselinePage.cookie === `layer_profile=${s.profile}`),
    browserMainFramesRemaining: browserFrames.length,
    hiddenBrowserMainFrames: browserFrames.filter(w => !w.visible).length,
    maxBrowserMainFramesDuringSwitching: Math.max(0, ...cycles.map(c => browserFramesIn(c.inventory).length)),
    mainWindowCountAlwaysOne: completeCycles && cycles.every(c =>
      browserFramesIn(c.inventory).length === 0
      && (c.inventory ?? []).filter(w => w.pid === c.pid && w.layer === 0
        && !isInputHelper(w) && Number(w.bounds?.Width) >= 300 && Number(w.bounds?.Height) >= 200).length === 1),
    singleWindowAccepted: false,
    productionReady: false,
    reason: browserFrames.length ? "original-browser-main-frames-still-exist"
      : "compositor-probe-is-not-a-complete-view-lifecycle-input-and-platform-acceptance",
  };
}

export class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.pending = new Map();
    this.next = 0;
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data));
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
      else waiter.resolve(message.result);
    });
    socket.addEventListener("close", () => {
      for (const waiter of this.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("Test CDP connection closed"));
      }
      this.pending.clear();
    });
  }
  static async connect(url) {
    if (!/^ws:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error("Expected a local test CDP socket");
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { socket.close(); reject(new Error("CDP connect timeout")); }, 10000);
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP connect failed")); }, { once: true });
    });
    return new Cdp(socket);
  }
  call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
}

export async function runLayerProbe(options) {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("This probe requires macOS arm64");
  const lockPath = await realpath(options.lock);
  const lock = await json(lockPath);
  if (lock.platform !== "macos" || lock.arch !== "aarch64"
    || lock.chromiumVersion !== PINNED_ENGINE.version || lock.engineBuild !== PINNED_ENGINE.build) {
    throw new Error("Engine lock does not match the fixed macOS arm64 version/build");
  }
  const engine = await realpath(path.resolve(path.dirname(lockPath), lock.engineRoot));
  const executable = await realpath(path.resolve(engine, lock.executable));
  if (!isWithin(path.dirname(lockPath), engine) || !isWithin(engine, executable)) {
    throw new Error("Engine lock must describe its contained isolated experiment bundle");
  }
  const output = path.join(await realpath(path.dirname(path.resolve(options.output))), path.basename(options.output));
  if (isWithin(engine, output) || isWithin(output, engine)) throw new Error("Output must be disjoint from engine");
  const before = await inventoryTree(engine);
  const sorted = object => JSON.stringify(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));
  if (sorted(before) !== sorted(lock.files)) throw new Error("Engine full-tree lock mismatch");
  await mkdir(output, { mode: 0o700 });
  await mkdir(path.join(output, "bin"));
  const report = {
    schemaVersion: 1, startedAt: new Date().toISOString(), platform: "macos-arm64",
    status: "running", engineLock: lockPath, engineVersion: lock.chromiumVersion, engineBuild: lock.engineBuild,
    engineLockSha256: await hashFile(lockPath), executableSha256: await hashFile(executable),
    probeSourceSha256: await hashFile(source),
    probeControllerSha256: await hashFile(fileURLToPath(import.meta.url)),
    engineFiles: Object.keys(before).length, retireSourceWindows: options.retire,
    windowlessRequested: options.windowless === true,
    commands: [], sources: [], cycles: [], nativeInput: [], screenshotsAreEvidenceOnly: true,
    noCanvasNoWebViewNoCdpInput: true, productionReady: false,
    unverified: ["OS Chinese IME candidate window", "complete native focus and clipboard",
      "proxy/fingerprint isolation", "popups/downloads/extensions", "production Tauri integration", "Windows"],
  };
  const children = [], logs = [], sockets = [];
  let server, interrupted = false;
  const signal = () => { interrupted = true; };
  process.on("SIGINT", signal);
  process.on("SIGTERM", signal);
  function run(command, args, timeout = 30000) {
    const r = spawnSync(command, args, { encoding: "utf8", timeout, maxBuffer: 4 * 1024 * 1024 });
    report.commands.push({ command: [command, ...args], exitStatus: r.status, signal: r.signal,
      stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error?.message });
    if (r.error || r.status !== 0) throw new Error(`Command failed: ${command}: ${r.error?.message ?? r.stderr}`);
    return r.stdout;
  }
  async function start(command, args, env, name) {
    const log = await open(path.join(output, `${name}.log`), "wx");
    logs.push(log);
    const child = spawn(command, args, { env, stdio: ["ignore", log.fd, log.fd], detached: true });
    const record = { name, command: [command, ...args], pid: child.pid };
    report.commands.push(record);
    const done = new Promise(resolve => {
      child.once("exit", (code, signal) => { record.exitStatus = code; record.signal = signal; resolve(); });
      child.once("error", error => { record.error = error.message; resolve(); });
    });
    children.push({ child, record, done });
    await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
    return child;
  }
  async function wait(check, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (interrupted) throw new Error("Probe interrupted");
      if (children.some(({ child }) => child.exitCode !== null || child.signalCode !== null)) {
        throw new Error(`A probe process exited while waiting for ${label}`);
      }
      try { const value = await check(); if (value) return value; }
      catch (error) { if (!["ENOENT", "ECONNREFUSED"].includes(error.code) && !(error instanceof SyntaxError)) throw error; }
      await pause(40);
    }
    throw new Error(`Timeout waiting for ${label}`);
  }
  async function atomic(file, value) {
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(value));
    await rename(tmp, file);
  }
  const native = path.join(output, "bin/LayerBridge");
  const nativeApp = path.join(output, "bin/LayerBridge.app");
  const nativeAppContents = path.join(nativeApp, "Contents");
  const nativeAppExecutable = path.join(nativeAppContents, "MacOS", "LayerBridge");
  const nativeAppInfo = path.join(nativeAppContents, "Info.plist");
  const library = path.join(output, "bin/LayerBridge.dylib");
  const hostState = path.join(output, "host.json"), control = path.join(output, "control.json");
  const capture = async (name, id, minWidth = 0) => {
    const file = path.join(output, `${name}.png`);
    // WindowServer can transiently reject a capture during a layer commit.
    // Retain every failed command, and only accept decoded pixels from an
    // actual successful retry of this same window.
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        run("screencapture", ["-x", "-o", "-l", String(id), file]);
        const image = JSON.parse(run(native, ["image", file]));
        if (image.width < minWidth) throw new Error(`Window is still animating: ${image.width} < ${minWidth}`);
        return { ...image, file, captureAttempt: attempt };
      } catch (error) {
        if (attempt === 3) throw error;
        await pause(150);
      }
    }
  };
  try {
    const flags = ["-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations",
      "-framework", "AppKit", "-framework", "QuartzCore", "-framework", "ImageIO"];
    const hostSource = options.embedded
      ? fileURLToPath(new URL("./native-host/probe-macos-embedded-host.m", import.meta.url)) : source;
    report.embeddedHost = options.embedded === true;
    report.hostSourceSha256 = await hashFile(hostSource);
    run("clang", [...flags, hostSource, "-o", native]);
    run("clang", ["-dynamiclib", "-DLAYER_BRIDGE_OBSERVER", ...flags, source, "-o", library]);
    run("codesign", ["--force", "--sign", "-", library]);
    await mkdir(path.dirname(nativeAppExecutable), { recursive: true });
    await copyFile(native, nativeAppExecutable);
    await chmod(nativeAppExecutable, 0o755);
    await writeFile(nativeAppInfo, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>LayerBridge</string>
  <key>CFBundleIdentifier</key><string>com.niuniu.shardx.layerbridge.probe</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>ShardX LayerBridge Probe</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleSignature</key><string>????</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
`);
    run("codesign", ["--force", "--deep", "--sign", "-", nativeApp]);
    const environment = { ...process.env };
    for (const name of Object.keys(environment)) {
      if (name.startsWith("SHARDX_LAYER_BRIDGE_") || ["DYLD_INSERT_LIBRARIES", "SHARDX_BROWSER_UNREAD_STATE",
        "NIUNIU_NATIVE_PROBE_SNAPSHOT", "NIUNIU_NATIVE_PROBE_PROFILE"].includes(name)) delete environment[name];
    }
    const fixtureToken = randomUUID();
    server = createServer((request, response) => {
      const url = new URL(request.url, "http://127.0.0.1");
      const profile = url.searchParams.get("profile");
      if (url.searchParams.get("token") !== fixtureToken || !["A", "B"].includes(profile)) {
        response.writeHead(404).end(); return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(`<!doctype html><meta charset="utf-8"><title>Native bridge ${profile}</title>
<style>body{background:rgb(${profile === "A" ? "30,95,180" : "150,45,70"});color:white;margin:20px}
textarea{position:fixed;top:95px;display:block;width:400px;height:80px}#space{height:3000px}
h1{position:fixed;top:10px}
#tick{position:fixed;bottom:20px;font-size:24px}</style>
<h1>原生合成层 · ${profile}</h1><textarea>draft-${profile}</textarea><p id="tick">0</p><div id="space"></div>
<script>
window.instance=crypto.randomUUID();window.initialStorage=localStorage.getItem("layer-profile");
window.initialCookie=document.cookie;localStorage.setItem("layer-profile","${profile}");
document.cookie="layer_profile=${profile}; SameSite=Strict; Path=/";
setInterval(()=>document.querySelector("#tick").textContent=String(Date.now()),250);
</script>`);
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject); server.listen(0, "127.0.0.1", resolve);
    });
    const port = server.address().port;
    for (const profile of ["A", "B"]) {
      const userData = path.join(output, `profile-${profile}`);
      const snapshot = path.join(output, `source-${profile}.json`);
      await mkdir(userData);
      await mkdir(`${snapshot}.commands`, { mode: 0o700 });
      const session = randomUUID();
      const env = { ...environment, DYLD_INSERT_LIBRARIES: library, SHARDX_LAYER_BRIDGE_SNAPSHOT: snapshot,
        SHARDX_LAYER_BRIDGE_PROFILE: profile, SHARDX_LAYER_BRIDGE_SESSION: session,
        SHARDX_LAYER_BRIDGE_HOST_STATE: hostState };
      if (options.retire) env.SHARDX_LAYER_BRIDGE_RETIRE = "1";
      if (options.windowless) env.SHARDX_LAYER_BRIDGE_WINDOWLESS = "1";
      const child = await start(executable, [
        `--user-data-dir=${userData}`, "--no-first-run", "--no-default-browser-check",
        ...(options.windowless ? ["--headless=new"] : []),
        "--disable-background-networking", "--disable-component-update", "--disable-extensions", "--disable-sync",
        "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
        "--no-proxy-server", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
        options.initialBlank ? "about:blank" : `http://127.0.0.1:${port}/?profile=${profile}&token=${fixtureToken}`,
      ], env, `browser-${profile}`);
      const record = { profile, pid: child.pid, session, generation: 1, snapshot, userData };
      report.sources.push(record);
      const state = await wait(async () => {
        const state = await json(snapshot);
        return validateLayerBinding(record, state)
          && (options.windowless ? state.sourceWindowId === -1 : state.sourceWindowId > 0) && state;
      }, `${profile} native exported layer`);
      Object.assign(record, { contextId: state.contextId, sourceWindowId: state.sourceWindowId });
      const targets = await wait(async () => {
        const [cdpPort] = (await readFile(path.join(userData, "DevToolsActivePort"), "utf8")).split(/\r?\n/);
        const targets = await (await fetch(`http://127.0.0.1:${Number(cdpPort)}/json/list`)).json();
        return targets.find(target => target.type === "page" && (options.initialBlank || target.url.includes(fixtureToken)));
      }, `${profile} fixture target`);
      record.targetId = targets.id;
      record.cdp = await Cdp.connect(targets.webSocketDebuggerUrl);
      sockets.push(record.cdp.socket);
      if (options.initialBlank) await record.cdp.call("Page.navigate", { url: `http://127.0.0.1:${port}/?profile=${profile}&token=${fixtureToken}` });
      await wait(() => record.cdp.evaluate("Boolean(window.instance && document.querySelector('textarea'))"), `${profile} fixture ready`);
    }
    // Launch through LaunchServices so AppKit registers the host as a regular
    // foreground application. Directly executing Contents/MacOS/LayerBridge
    // leaves a command-line process background-only under a non-interactive
    // controller, even when activationPolicy is set at runtime.
    await start("open", ["-W", "-n", nativeApp, "--args", "host", control, hostState], environment, "host");
    await wait(async () => (await json(hostState)).windowId > 0, "native host");
    const input = async (record, action, values = {}, foreign = false) => {
      const requestId = randomUUID();
      const request = { requestId, profile: record.profile, pid: record.pid, session: foreign ? randomUUID() : record.session,
        generation: record.generation, targetId: record.targetId, action, ...values };
      await atomic(path.join(`${record.snapshot}.commands`, `${Date.now()}-${requestId}.json`), request);
      const ack = await wait(() => json(`${record.snapshot}.ack-${requestId}.json`), `${record.profile} native ${action}`);
      return { request, ack };
    };
    let inputSequence = 0;
    const hostInput = async (record, action, values = {}) => {
      const focusSequence = ++inputSequence;
      await atomic(`${hostState}.input.json`, { sequence: focusSequence, action: "focusHost" });
      await wait(async () => {
        const host = await json(hostState);
        return host.key && host.applicationActive && host.frontmostPid === host.pid;
      }, "test host actual keyboard focus");
      const sequence = ++inputSequence;
      await atomic(`${hostState}.input.json`, { sequence, action, ...values });
      const dispatch = await wait(async () => {
        const value = await json(`${hostState}.input-ack.json`);
        return value.sequence === sequence && value;
      }, `${record.profile} host ${action}`);
      if (!dispatch.requestId || dispatch.sourcePid !== record.pid || dispatch.session !== record.session)
        throw new Error("Host input was not routed to the active native view");
      const ack = await wait(() => json(`${record.snapshot}.ack-${dispatch.requestId}.json`), `${record.profile} source ${action}`);
      return { action, values, dispatch, ack };
    };
    const stateExpression = `({instance:window.instance,draft:document.querySelector("textarea").value,
scrollY,storage:localStorage.getItem("layer-profile"),cookie:document.cookie,initialStorage,initialCookie})`;
    let setupSequence = 0;
    for (const record of report.sources) {
      const request = { sequence: ++setupSequence, profile: record.profile, pid: record.pid,
        session: record.session, generation: 1, snapshot: record.snapshot, targetId: record.targetId };
      await atomic(control, request);
      await wait(async () => (await json(hostState)).appliedSequence === setupSequence, `${record.profile} initial host focus`);
      if (options.windowless) {
        await wait(async () => {
          const state = await json(record.snapshot), host = await json(hostState);
          return Math.abs(state.viewport[2] - host.contentWidth) <= 1
            && Math.abs(state.viewport[3] - host.contentHeight) <= 1;
        }, `${record.profile} native viewport resize`);
      }
      await pause(200);
      record.focus = await input(record, "focus");
      if (options.windowless) {
        const host = await json(hostState);
        record.nativeClick = await hostInput(record, "click", { x: 80, y: host.contentHeight - 125 });
        await pause(120);
        await hostInput(record, "command", { selector: "moveToEndOfDocument:" });
      } else {
        await record.cdp.evaluate("document.querySelector('textarea').focus();document.querySelector('textarea').setSelectionRange(9999,9999)");
      }
      await pause(150);
      const text = `中文-${record.profile}`;
      if (options.windowless) {
        await hostInput(record, "marked", { text: "候选" });
        await pause(100);
      }
      const result = options.windowless ? await hostInput(record, "insert", { text }) : await input(record, "insert", { text });
      let actual;
      for (let i = 0; i < 25; i++) {
        actual = await record.cdp.evaluate("document.querySelector('textarea').value");
        if (actual === `draft-${record.profile}${text}`) break;
        await pause(40);
      }
      report.nativeInput.push({ profile: record.profile, ...result, actual, passed: actual === `draft-${record.profile}${text}` });
      const rejected = await input(record, "insert", { text: "FOREIGN" }, true);
      report.nativeInput.push({ profile: record.profile, ...rejected,
        passed: rejected.ack.succeeded === false
          && await record.cdp.evaluate("document.querySelector('textarea').value") === actual });
      const staleTarget = await input(record, "insert", { text: "CLOSED-TARGET", targetId: "closed-target" });
      report.nativeInput.push({ profile: record.profile, ...staleTarget,
        passed: staleTarget.ack.succeeded === false
          && await record.cdp.evaluate("document.querySelector('textarea').value") === actual });
      if (options.windowless) {
        const host = await json(hostState);
        const before = await record.cdp.evaluate("scrollY");
        const result = await hostInput(record, "scroll", { x: host.contentWidth - 30, y: 250,
          deltaX: 0, deltaY: -240, precise: true, modifiers: 0, phase: 0, momentum: 0 });
        await pause(200);
        const after = await record.cdp.evaluate("scrollY");
        (report.nativeScroll ??= []).push({ profile: record.profile, before, after, ...result, passed: after > before });
      } else await record.cdp.evaluate("scrollTo(0,240)");
      record.baselinePage = await record.cdp.evaluate(stateExpression);
    }
    report.selectionSequenceBase = setupSequence;
    for (let index = 0; index < options.cycles; index++) {
      const record = report.sources[index % 2];
      const request = { sequence: setupSequence + index + 1, profile: record.profile, pid: record.pid,
        session: record.session, generation: 1, snapshot: record.snapshot, targetId: record.targetId };
      await atomic(control, request);
      const state = await wait(async () => {
        const current = await json(hostState);
        return current.appliedSequence === request.sequence && current;
      }, `native layer rebind ${request.sequence}`);
      await pause(index === 0 ? 800 : 50);
      const image = options.capture ? await capture(`cycle-${String(index + 1).padStart(3, "0")}-${record.profile}`, state.windowId, state.contentWidth) : undefined;
      const currentPage = await record.cdp.evaluate(stateExpression);
      const sourceSnapshots = await Promise.all(report.sources.map(s => json(s.snapshot)));
      const rawInventory = JSON.parse(run(native, ["inventory", String(state.pid), ...report.sources.map(s => String(s.pid))]));
      const inventory = rawInventory.map(window => {
        const owner = window.pid === state.pid ? state : sourceSnapshots.find(s => s.pid === window.pid);
        const nativeWindow = owner?.nativeWindows?.find(w => w.id === window.id);
        return nativeWindow ? { ...window, nativeClass: nativeWindow.class, hasWebContent: nativeWindow.hasWebContent } : window;
      });
      report.cycles.push({ ...state, nativeLayerAttached: Boolean(state.nativeLayerAttached), image, currentPage, inventory, sourceSnapshots });
      if (JSON.stringify(currentPage) !== JSON.stringify(record.baselinePage)) {
        throw new Error(`Page instance/draft/scroll/storage continuity changed in ${record.profile}`);
      }
      if ((index + 1) % 20 === 0) console.log(`Native layer rebinds: ${index + 1}/${options.cycles}`);
    }
    report.inventory = report.cycles.at(-1).inventory;
    const last = report.sources[(options.cycles - 1) % 2];
    const invalidSequence = setupSequence + options.cycles + 1;
    await atomic(control, { sequence: invalidSequence, ...last, cdp: undefined, session: randomUUID() });
    report.staleHostRequest = await wait(async () => {
      const state = await json(hostState);
      return state.sequence === invalidSequence && state;
    }, "stale host request rejected");
    report.staleHostRejected = report.staleHostRequest.rejection === "stale-or-foreign-session"
      && report.staleHostRequest.appliedSequence === setupSequence + options.cycles;
    // Confirm that this is a real transition from an attached layer. The host
    // publishes its state every 100 ms, while a rejected stale request can
    // overwrite the short-lived rejection text every 20 ms. Read stable detach
    // fields instead of waiting for that transient error string.
    const beforeExpiry = await json(hostState);
    const expectedAppliedSequence = setupSequence + options.cycles;
    if (beforeExpiry.sequence !== invalidSequence
        || beforeExpiry.appliedSequence !== expectedAppliedSequence
        || beforeExpiry.sourcePid !== last.pid
        || beforeExpiry.contextId !== last.contextId
        || beforeExpiry.nativeLayerAttached !== true) {
      throw new Error("Heartbeat expiry probe did not begin from the expected attached source");
    }
    // Suspend only the fresh experiment's browser main process. Its last snapshot
    // stays on disk, so the host must detach on expiry rather than trust that file.
    process.kill(last.pid, "SIGSTOP");
    try {
      const state = await wait(async () => {
        const current = await json(hostState);
        return isHeartbeatExpiryDetach(current, invalidSequence) && current;
      }, "source heartbeat expiry detach", 6000);
      const frozenSnapshot = await json(last.snapshot);
      const sourceAgeMs = Date.now() - frozenSnapshot.timestamp;
      let sourceStillAlive = false;
      try { process.kill(last.pid, 0); sourceStillAlive = true; } catch {}
      report.heartbeatExpiry = { state, sourceStillAlive, sourceAgeMs,
        previouslyAppliedSequence: beforeExpiry.appliedSequence,
        passed: sourceStillAlive && sourceAgeMs > 2000 && isHeartbeatExpiryDetach(state, invalidSequence) };
    } finally {
      process.kill(last.pid, "SIGCONT");
    }
    await wait(async () => validateLayerBinding(last, await json(last.snapshot)), "source heartbeat resumes");
    const recoverySequence = invalidSequence + 1;
    await atomic(control, { sequence: recoverySequence, profile: last.profile, pid: last.pid,
      session: last.session, generation: last.generation, snapshot: last.snapshot, targetId: last.targetId });
    const recovered = await wait(async () => {
      const current = await json(hostState);
      return current.appliedSequence === recoverySequence && current;
    }, "source layer rebind after heartbeat recovery");
    const recoveryPage = await last.cdp.evaluate(stateExpression);
    report.heartbeatRecovery = { state: recovered, page: recoveryPage,
      passed: recovered.nativeLayerAttached === true
        && JSON.stringify(recoveryPage) === JSON.stringify(last.baselinePage) };
    await atomic(control, { sequence: recoverySequence + 1, action: "detach" });
    await wait(async () => (await json(hostState)).contextId === 0, "native layer detach");
    report.restoration = [];
    for (const record of report.sources) {
      const result = await input(record, "restore");
      await wait(async () => (await json(record.snapshot)).restored === true, `${record.profile} native source restoration`);
      const restoredPage = await record.cdp.evaluate(stateExpression);
      const restoredSource = await json(record.snapshot);
      await pause(300);
      const image = options.capture ? await capture(`restored-${record.profile}`, restoredSource.restoredWindowId) : undefined;
      report.restoration.push({ profile: record.profile, ...result, restoredSource, restoredPage, image,
        passed: result.ack.succeeded === true && restoredSource.sourceVisible === true
          && (!options.capture || (image.samples > 0 && image[record.profile] / image.samples > 0.25))
          && JSON.stringify(restoredPage) === JSON.stringify(record.baselinePage) });
    }
    report.assessment = assessLayerBridge(report);
    report.status = "experimental-compositor-tested-not-product-accepted";
  } catch (error) {
    report.status = "probe-error";
    report.error = error.stack ?? String(error);
  } finally {
    for (const socket of sockets) socket.close();
    await writeFile(`${hostState}.stop`, "");
    for (const record of report.sources) await writeFile(`${record.snapshot}.stop`, "");
    for (const item of children) {
      if (item.child.exitCode === null && item.child.signalCode === null) {
        await Promise.race([item.done, pause(5000)]);
        if (item.child.exitCode === null && item.child.signalCode === null) {
          item.child.kill("SIGTERM");
          await Promise.race([item.done, pause(3000)]);
          if (item.child.exitCode === null && item.child.signalCode === null) {
            try { process.kill(-item.child.pid, "SIGKILL"); } catch {}
            await item.done;
          }
        }
      }
    }
    if (server) await new Promise(resolve => server.close(resolve));
    for (const log of logs) await log.close();
    const after = await inventoryTree(engine);
    report.engineUnchanged = sorted(before) === sorted(after);
    if (!report.engineUnchanged) { report.status = "probe-error"; report.error = "Experiment engine changed"; }
    report.finishedAt = new Date().toISOString();
    // CDP clients are test-controller objects, never part of the persisted report.
    for (const record of report.sources) delete record.cdp;
    await writeFile(path.join(output, "REPORT.json"), JSON.stringify(report, null, 2) + "\n");
    process.off("SIGINT", signal);
    process.off("SIGTERM", signal);
  }
  console.log(JSON.stringify({ status: report.status, report: path.join(output, "REPORT.json"),
    assessment: report.assessment, engineUnchanged: report.engineUnchanged, error: report.error }, null, 2));
  return report.status === "probe-error" ? 1 : 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseLayerArgs(process.argv.slice(2));
    if (options.help) console.log(`macOS native compositor feasibility probe (not production acceptance).
node scripts/probe-macos-layer-bridge.mjs --engine-lock ENGINE-LOCK.json --output NEW_DIRECTORY
  [--cycles 2..10] [--windowless | --retire-source-windows] [--embedded] [--no-capture]
Uses two fresh profiles and the existing isolated, tree-locked engine without copying/upgrading it.
Exit 2: experiment finished, product acceptance remains incomplete. Exit 1: probe failure.`);
    else process.exitCode = await runLayerProbe(options);
  } catch (error) { console.error(error.stack ?? String(error)); process.exitCode = 1; }
}
