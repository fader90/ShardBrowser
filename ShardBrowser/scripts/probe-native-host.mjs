import { mkdir, readFile, writeFile, realpath, access, open } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PINNED_ENGINE, parseProbeArgs, validateDescriptor, copyPinnedTree, inventoryTree,
  hashFile, readJson, assessNativeHosting, assessSyntheticStorage, assessPageContinuity, isWithin,
} from "./lib/native-host-probe.mjs";
import { inspectExtension } from "./lib/extension-variant.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const options = parseProbeArgs(process.argv.slice(2));
if (options.help) {
  console.log(`Native hosting evidence probe (exit 0: utility success, 2: product acceptance blocked, 1: probe error)
node scripts/probe-native-host.mjs --mode inspect|observe --engine APP_OR_DIRECTORY
  --runtime-manifest JSON --extension-source DIRECTORY --variant lan-10|lan-192 --output NEW_DIRECTORY
  [--duration-ms 2000..30000]
node scripts/probe-native-host.mjs --mode compile-windows --output NEW_DIRECTORY
observe opens a native diagnostic host and two isolated, fresh browser profiles.
It measures independent windows; it does not implement or certify native embedding.
Pinned engine: ${PINNED_ENGINE.version} / build ${PINNED_ENGINE.build}.`);
  process.exit(0);
}

const output = path.resolve(options.output);
// Resolve aliases before creating anything: even a failed run must leave live inputs alone.
const resolvedOutput = path.join(await realpath(path.dirname(output)), path.basename(output));
for (const input of [options.engine, options.extension].filter(Boolean)) {
  const protectedRoot = await realpath(input);
  if (isWithin(protectedRoot, resolvedOutput) || isWithin(resolvedOutput, protectedRoot)) {
    throw new Error("Output must be disjoint from source engine and extension directories");
  }
}
await mkdir(output, { recursive: false });
const report = {
  schemaVersion: 1, mode: options.mode, status: "running",
  host: { platform: process.platform, arch: process.arch },
  commands: [], startedAt: new Date().toISOString(),
  acceptance: { productionReady: false },
  prerequisites: {
    verifiedNativeHostingABI: "not-supplied",
    requiredCapabilities: ["create per-profile native view", "attach/detach to host", "activate and focus",
      "resize with DPI", "tab and popup ownership", "permission and extension surfaces", "destroy and crash recovery"],
  },
};
const children = [];
const streams = [];
let server;
let engine;
let extensionEntries;
let interrupted = false;
const onSignal = () => { interrupted = true; };
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function saveReport() {
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, "REPORT.json"), `${JSON.stringify(report, null, 2)}\n`);
}
function run(command, args, { optional = false, environment = {} } = {}) {
  const result = spawnSync(command, args, { env: { ...process.env, ...environment },
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 60000 });
  report.commands.push({ command: [command, ...args], exitStatus: result.status, signal: result.signal,
    stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error?.message });
  if (result.error || result.status !== 0) {
    if (!optional) throw new Error(`Probe command failed: ${command}: ${result.error?.message ?? result.stderr}`);
  }
  return result;
}
async function start(command, args, env, name, snapshot) {
  const logPath = path.join(output, `${name}.log`);
  const log = await open(logPath, "wx");
  streams.push(log);
  const child = spawn(command, args, {
    env, stdio: ["ignore", log.fd, log.fd], detached: process.platform !== "win32",
  });
  const record = { name, command: [command, ...args], pid: child.pid, log: logPath, snapshot };
  report.commands.push(record);
  const exited = new Promise(resolve => {
    child.once("exit", (code, signal) => { record.exitStatus = code; record.signal = signal; resolve(); });
    child.once("error", error => { record.error = error.message; resolve(); });
  });
  children.push({ child, record, exited });
  await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  return child;
}
async function waitFor(check, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (interrupted) throw new Error("Probe interrupted");
    const failed = children.find(({ child }) => child.exitCode !== null || child.signalCode !== null);
    if (failed) throw new Error(`${failed.record.name} exited before ${label}; see ${failed.record.log}`);
    if (await check()) return;
    await pause(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
function buildHelper(platform) {
  const binary = path.join(output, platform === "win32" ? "native-host-probe.exe" : "native-host-probe");
  if (platform === "win32") {
    const compiler = process.platform === "win32" ? "gcc" : "x86_64-w64-mingw32-gcc";
    run(compiler, ["-std=c11", "-Wall", "-Wextra", "-Werror", "-municode",
      path.join(root, "scripts/native-host/probe-windows.c"), "-o", binary, "-luser32", "-lgdi32"]);
  } else {
    const flags = ["-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations",
      "-framework", "AppKit", "-framework", "CoreGraphics"];
    const source = path.join(root, "scripts/native-host/probe-macos.m");
    run("clang", [...flags, source, "-o", binary]);
    run("clang", ["-dynamiclib", "-DPROBE_OBSERVER", ...flags, source, "-o", path.join(output, "NativeObserver.dylib")]);
    run("codesign", ["--force", "--sign", "-", path.join(output, "NativeObserver.dylib")]);
  }
  return binary;
}
async function observe(binary, nativeHelper) {
  const proofs = [];
  server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/proof" && request.method === "POST") {
      let body = "";
      try {
        for await (const chunk of request) {
          body += chunk;
          if (body.length > 4096) throw new Error("Oversized synthetic proof");
        }
        const proof = JSON.parse(body);
        if (!["A", "B"].includes(proof.profile)) throw new Error("Unknown synthetic profile");
        proofs.push({ ...proof, receivedAt: Date.now() });
        response.writeHead(204).end();
      } catch {
        response.writeHead(400).end();
      }
      return;
    }
    const profile = url.searchParams.get("profile");
    if (url.pathname !== "/" || !["A", "B"].includes(profile)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(`<!doctype html><meta charset="utf-8"><title>niuniu native probe ${profile}</title>
<h1>Native hosting probe ${profile}</h1><textarea aria-label="synthetic draft">draft-${profile}</textarea><div style="height:3000px"></div>
<script>
const profile = ${JSON.stringify(profile)};
const session = crypto.randomUUID();
const beforeStorage = localStorage.getItem("native_probe");
const beforeCookie = document.cookie;
localStorage.setItem("native_probe", profile);
document.cookie = "native_probe=" + profile + "; SameSite=Strict; Path=/";
scrollTo(0, 240);
const send = () => fetch("/proof", {method: "POST", body: JSON.stringify({profile, session,
 beforeStorage, beforeCookie, draft: document.querySelector("textarea").value, scrollY,
 storage: localStorage.getItem("native_probe"), cookie: document.cookie})});
send();
setInterval(send, 500);
</script>`);
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  const env = { ...process.env };
  delete env.DYLD_INSERT_LIBRARIES;
  delete env.SHARDX_BROWSER_UNREAD_STATE;
  const hostSnapshot = path.join(output, "host.json");
  const host = await start(nativeHelper, ["host", hostSnapshot], env, "host", hostSnapshot);
  const profiles = [];
  // Retain partial evidence when startup, networking or module loading fails.
  report.observation = { hostPid: host.pid, profiles, proofs };
  for (const profile of ["A", "B"]) {
    const data = path.join(output, `profile-${profile}`);
    await mkdir(data);
    const snapshot = path.join(output, `browser-${profile}.json`);
    const browserEnv = { ...env };
    if (process.platform === "darwin") {
      browserEnv.DYLD_INSERT_LIBRARIES = path.join(output, "NativeObserver.dylib");
      browserEnv.NIUNIU_NATIVE_PROBE_SNAPSHOT = snapshot;
      browserEnv.NIUNIU_NATIVE_PROBE_PROFILE = profile;
    }
    const child = await start(binary, [
      `--user-data-dir=${data}`, "--no-first-run", "--no-default-browser-check",
      "--disable-background-networking", "--disable-component-update", "--disable-sync",
      "--disable-extensions", "--disable-default-apps", "--metrics-recording-only",
      "--no-proxy-server", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
      `http://127.0.0.1:${port}/?profile=${profile}`,
    ], browserEnv, `browser-${profile}`, process.platform === "darwin" ? snapshot : undefined);
    profiles.push({ profile, pid: child.pid, userData: data, snapshot });
  }
  await waitFor(() => proofs.some(p => p.profile === "A") && proofs.some(p => p.profile === "B"), "both fresh same-origin pages");
  await waitFor(async () => {
    try {
      await access(hostSnapshot);
      if (process.platform === "darwin") {
        for (const profile of profiles) {
          if (!(await readJson(profile.snapshot)).windows.some(w => w.visible && w.topLevel)) return false;
        }
      }
      return true;
    } catch { return false; }
  }, "native snapshots");
  const crossProcessAttachment = [];
  report.observation.crossProcessAttachment = crossProcessAttachment;
  if (process.platform === "darwin") {
    const hostState = await readJson(hostSnapshot);
    const hostWindow = hostState.windows.find(window => window.topLevel && window.visible);
    if (!hostWindow) throw new Error("Native host has no visible top-level window for the peer lookup");
    for (const profile of profiles) {
      const requestId = randomUUID();
      await writeFile(`${profile.snapshot}.attach-request.json`, JSON.stringify({
        requestId, hostPid: host.pid, hostWindowId: hostWindow.id,
      }), { flag: "wx" });
      await waitFor(async () => {
        try { return (await readJson(profile.snapshot)).crossProcessAttachment?.requestId === requestId; }
        catch { return false; }
      }, `profile ${profile.profile} cross-process AppKit lookup`);
      const result = (await readJson(profile.snapshot)).crossProcessAttachment;
      crossProcessAttachment.push({ profile: profile.profile, ...result });
      if (result.callerPid !== profile.pid || result.hostPid !== host.pid
        || result.hostWindowId !== hostWindow.id || result.peerOwnerVerified !== true
        || result.ownWindowLookupSucceeded !== true) {
        throw new Error(`Profile ${profile.profile} peer lookup lacks verified process/window identity`);
      }
    }
  }
  async function targets(profile) {
    const descriptor = (await readFile(path.join(profile.userData, "DevToolsActivePort"), "utf8")).split(/\r?\n/);
    const port = Number(descriptor[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid test browser DevTools port");
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(`Test browser targets: HTTP ${response.status}`);
    return (await response.json()).map(({ id, type, title, url }) => ({ id, type, title, url }));
  }
  for (const profile of profiles) profile.targetsBefore = await targets(profile);
  const activations = [];
  for (const profile of [...profiles, ...profiles]) {
    const result = run(nativeHelper, ["activate", String(profile.pid)], { optional: true });
    await pause(250);
    const inventory = JSON.parse(run(nativeHelper, ["inventory", String(host.pid), ...profiles.map(p => String(p.pid))]).stdout);
    const nativeSnapshot = process.platform === "darwin" ? await readJson(profile.snapshot) : null;
    activations.push({ profile: profile.profile, request: result.status === 0 ? JSON.parse(result.stdout) : { failed: true },
      actualKeyWindow: nativeSnapshot?.windows.some(w => w.key) ?? inventory.some(w => w.pid === profile.pid && w.key),
      inventory });
  }
  await pause(options.durationMs);
  const inventory = JSON.parse(run(nativeHelper, ["inventory", String(host.pid), ...profiles.map(p => String(p.pid))]).stdout);
  const snapshots = {};
  for (const profile of profiles) {
    profile.targetsAfter = await targets(profile);
    if (process.platform === "darwin") snapshots[profile.profile] = await readJson(profile.snapshot);
  }
  report.observation = {
    hostPid: host.pid, host: await readJson(hostSnapshot), profiles, inventory, snapshots, activations, crossProcessAttachment,
    syntheticStorage: assessSyntheticStorage(proofs), proofs,
    pageContinuity: assessPageContinuity(proofs),
    extensionExecution: { formalExtensionLoadRequested: false, disableExtensionsRequested: true,
      actualExtensionTargets: profiles.flatMap(profile => profile.targetsAfter.filter(target => target.url.startsWith("chrome-extension://"))
        .map(target => ({ profile: profile.profile, ...target }))) },
    operations: { create: "observed", attach: "not-executed-no-verified-interface",
      resize: "not-run-attach-prerequisite-missing", inputMethod: "not-run-attach-prerequisite-missing" },
  };
  report.acceptance = assessNativeHosting(report.observation);
}
try {
  if (options.mode === "compile-windows") {
    const binary = buildHelper("win32");
    report.binary = { path: binary, sha256: await hashFile(binary) };
    report.status = "compiled-not-platform-accepted";
    report.acceptance = { productionReady: false, windowsRuntime: "not-executed" };
  } else {
    if (!((process.platform === "darwin" && process.arch === "arm64") || (process.platform === "win32" && process.arch === "x64"))) {
      throw new Error("Use macOS arm64 or Windows x64 for the pinned engine experiment");
    }
    const source = await realpath(options.engine);
    const outputReal = await realpath(output);
    if (isWithin(source, outputReal) || isWithin(outputReal, source)) throw new Error("Output must be disjoint from the source engine");
    report.engine = validateDescriptor(await readJson(options.manifest));
    report.extension = await inspectExtension(await realpath(options.extension), options.variant);
    report.extension.source = await realpath(options.extension);
    extensionEntries = await inventoryTree(report.extension.source);
    report.extension.treeSha256 = createHash("sha256").update(JSON.stringify(extensionEntries)).digest("hex");
    report.extension.fileManifest = "EXTENSION-FILES.json";
    await writeFile(path.join(output, "EXTENSION-FILES.json"), `${JSON.stringify(extensionEntries, null, 2)}\n`);
    report.launcher = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).version;
    report.git = run("git", ["-C", root, "rev-parse", "HEAD"]).stdout.trim();
    const copyDirectory = path.join(output, "engine");
    await mkdir(copyDirectory);
    engine = await copyPinnedTree(source, path.join(copyDirectory, path.basename(source)));
    report.engine.source = engine.source;
    report.engine.copy = engine.copy;
    report.engine.fileManifest = "ENGINE-FILES.json";
    await writeFile(path.join(output, "ENGINE-FILES.json"), `${JSON.stringify(engine.entries, null, 2)}\n`);
    const binary = process.platform === "darwin"
      ? path.join(engine.copy, "Contents/MacOS/ShardX") : path.join(engine.copy, "chrome.exe");
    report.engine.binarySha256 = await hashFile(binary);
    if (process.platform === "darwin") {
      const plist = JSON.parse(run("plutil", ["-convert", "json", "-o", "-", path.join(engine.copy, "Contents/Info.plist")]).stdout);
      if (plist.CFBundleShortVersionString !== PINNED_ENGINE.version) throw new Error("App bundle version differs from pinned runtime manifest");
      const framework = path.join(engine.copy, "Contents/Frameworks/ShardX Framework.framework/ShardX Framework");
      report.engine.frameworkSha256 = await hashFile(framework);
      report.engine.publicExports = run("nm", ["-gU", framework]).stdout.trim().split("\n");
      run("/opt/homebrew/bin/ipsw", ["macho", "info", binary, "--header"], { optional: true });
    } else {
      const version = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "(Get-Item -LiteralPath $env:NIUNIU_PROBE_BINARY).VersionInfo.ProductVersion"],
        { optional: true, environment: { NIUNIU_PROBE_BINARY: binary } });
      // The manifest and binary hash remain recorded even when PE metadata is absent.
      report.engine.peVersionInspection = version.status === 0 ? version.stdout.trim() : "not-available";
    }
    report.acceptance = assessNativeHosting({});
    if (options.mode === "observe") await observe(binary, buildHelper(process.platform));
    report.status = "blocked";
    report.otherPlatform = { status: "pending-runtime-validation", platform: process.platform === "darwin" ? "windows-x64" : "macos-arm64" };
  }
} catch (error) {
  report.status = "probe-error";
  report.error = error.message;
} finally {
  for (const { child, record } of children.toReversed()) {
    if (record.error) continue;
    if (child.exitCode !== null || child.signalCode !== null) continue;
    if (record.snapshot) await writeFile(`${record.snapshot}.stop`, "stop\n").catch(() => {});
    else if (process.platform === "win32") {
      // taskkill's default sends WM_CLOSE to windows owned by this exact test PID.
      run("taskkill.exe", ["/PID", String(child.pid), "/T"], { optional: true });
    } else child.kill("SIGTERM");
  }
  await Promise.race([Promise.all(children.map(c => c.exited)), pause(5000)]);
  for (const { child, record } of children) {
    if (record.error) continue;
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === "win32") run("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { optional: true });
      else { try { process.kill(-child.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; } }
      record.forcedCleanup = true;
    }
  }
  await Promise.all(children.map(c => c.exited));
  for (const { record } of children) {
    if (record.snapshot) {
      try { record.finalSnapshot = await readJson(record.snapshot); } catch { /* Startup failure is already recorded. */ }
    }
  }
  if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  for (const stream of streams) await stream.close();
  if (engine) {
    try {
      report.engine.originalUnchanged = JSON.stringify(await inventoryTree(engine.source)) === JSON.stringify(engine.entries);
      report.engine.copyUnchanged = JSON.stringify(await inventoryTree(engine.copy)) === JSON.stringify(engine.entries);
      if (!report.engine.originalUnchanged || !report.engine.copyUnchanged) {
        report.status = "probe-error"; report.error = "Engine tree changed during experiment";
      }
    } catch (error) { report.status = "probe-error"; report.error = error.message; }
  }
  if (extensionEntries) {
    try {
      report.extension.originalUnchanged = JSON.stringify(await inventoryTree(report.extension.source)) === JSON.stringify(extensionEntries);
      if (!report.extension.originalUnchanged) { report.status = "probe-error"; report.error = "Extension input changed during experiment"; }
    } catch (error) { report.status = "probe-error"; report.error = error.message; }
  }
  report.cleanup = { childrenExited: children.every(({ child, record }) => record.error || child.exitCode !== null || child.signalCode !== null), interrupted };
  await saveReport();
  process.removeListener("SIGINT", onSignal);
  process.removeListener("SIGTERM", onSignal);
}
console.log(JSON.stringify({ status: report.status, report: path.join(output, "REPORT.json"),
  nativeSingleWindow: report.acceptance.productionReady, reason: report.error ?? report.acceptance.reason ?? null }));
process.exitCode = report.status === "probe-error" ? 1 : report.status === "blocked" ? 2 : 0;
