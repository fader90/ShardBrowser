import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, symlink, rm, access } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  copyPinnedTree, inventoryTree, parseProbeArgs, validateDescriptor,
  assessNativeHosting, assessSyntheticStorage, assessPageContinuity, isWithin,
} from "../lib/native-host-probe.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const nativeSource = path.join(root, "scripts/native-host");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function temporary(body) {
  const directory = await mkdtemp(path.join(tmpdir(), "niuniu-native-probe-"));
  try { await body(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}
function execute(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
test("probe requires explicit deployment inputs and a bounded observation duration", () => {
  assert.deepEqual(parseProbeArgs(["--help"]), { help: true });
  assert.throws(() => parseProbeArgs(["--output", "/new"]), /Required/);
  assert.throws(() => parseProbeArgs(["--mode", "compile-windows", "--output", "/new", "--duration-ms", "Infinity"]), /integer/);
  assert.throws(() => parseProbeArgs(["--mode", "compile-windows", "--output", "/one", "--output", "/two"]), /duplicate/);
  assert.throws(() => parseProbeArgs(["--mode", "invented", "--output", "/one"]), /Choose/);
  assert.equal(parseProbeArgs(["--mode", "compile-windows", "--output", "/one"]).mode, "compile-windows");
});
test("engine pin checks installed version and build rather than a remote manifest default", () => {
  assert.deepEqual(validateDescriptor({ installed_chromium_version: "158.0.8127.36", installed_engine_build: "4", browser_etag: "etag" }),
    { version: "158.0.8127.36", build: "4", archive_etag: "etag" });
  assert.throws(() => validateDescriptor({ installed_chromium_version: "158.0.8127.37", installed_engine_build: "4" }), /pin mismatch/);
  assert.throws(() => validateDescriptor({ installed_chromium_version: "158.0.8127.36", installed_engine_build: "5" }), /pin mismatch/);
});
test("runtime copy preserves internal framework links and survives modification independently", async () => temporary(async directory => {
  const source = path.join(directory, "source");
  await mkdir(path.join(source, "Versions/v1"), { recursive: true });
  await writeFile(path.join(source, "Versions/v1/framework"), "original");
  await symlink("Versions/v1/framework", path.join(source, "framework"));
  const result = await copyPinnedTree(source, path.join(directory, "copy"));
  assert.deepEqual(await inventoryTree(result.copy), result.entries);
  await writeFile(path.join(result.copy, "framework"), "experiment");
  assert.equal(await readFile(path.join(source, "framework"), "utf8"), "original");
  assert.notDeepEqual(await inventoryTree(result.copy), result.entries);
}));
test("runtime inspection rejects links escaping into a live runtime", async () => temporary(async directory => {
  const source = path.join(directory, "source");
  await mkdir(source);
  await writeFile(path.join(directory, "live"), "protected");
  await symlink("../live", path.join(source, "escape"));
  await assert.rejects(copyPinnedTree(source, path.join(directory, "copy")), /External or absolute/);
  await assert.rejects(access(path.join(directory, "copy")), { code: "ENOENT" });
}));
test("runtime inspection rejects absolute internal links and overlapping copy roots", async () => temporary(async directory => {
  const source = path.join(directory, "source");
  await mkdir(source);
  await writeFile(path.join(source, "payload"), "original");
  await symlink(path.join(source, "payload"), path.join(source, "absolute"));
  await assert.rejects(inventoryTree(source), /External or absolute/);
  await assert.rejects(copyPinnedTree(source, path.join(source, "copy")), /disjoint/);
  assert.equal(isWithin(source, `${source}-other`), false);
}));
test("copy rejects an existing destination before adding any files", async () => temporary(async directory => {
  const source = path.join(directory, "source"), destination = path.join(directory, "destination");
  await mkdir(source);
  await mkdir(destination);
  await writeFile(path.join(source, "new"), "source");
  await writeFile(path.join(destination, "keep"), "user");
  await assert.rejects(copyPinnedTree(source, destination), /already exists/);
  assert.equal(await readFile(path.join(destination, "keep"), "utf8"), "user");
  await assert.rejects(access(path.join(destination, "new")), { code: "ENOENT" });
}));
test("independent top-levels, a hidden window or a lone host never certify embedding", () => {
  const independent = assessNativeHosting({
    hostPid: 1, profiles: [{ pid: 2 }, { pid: 3 }],
    inventory: [1, 2, 3].map(pid => ({ pid, topLevel: true, visible: true })),
  });
  assert.equal(independent.visibleBrowserTopLevels, 2);
  assert.equal(independent.visibleHostTopLevels, 1);
  assert.equal(independent.singleWindow, "failed-independent-top-levels");
  assert.equal(independent.productionReady, false);
  for (const visible of [true, false]) {
    const result = assessNativeHosting({ hostPid: 1, profiles: [{ pid: 2 }],
      inventory: [{ pid: 1, topLevel: true, visible: true }, { pid: 2, topLevel: false, visible }] });
    assert.equal(result.productionReady, false);
    assert.equal(result.attach, "not-executed-no-verified-interface");
  }
});
test("synthetic same-origin isolation needs both fresh contexts and rejects duplicate A or leaked state", () => {
  const proof = profile => ({ profile, beforeStorage: null, beforeCookie: "", storage: profile, cookie: `native_probe=${profile}` });
  assert.equal(assessSyntheticStorage([proof("A"), proof("B")]), "passed-fresh-same-origin-contexts");
  assert.equal(assessSyntheticStorage([proof("A"), proof("A")]), "not-proven");
  assert.equal(assessSyntheticStorage([proof("A"), { ...proof("B"), beforeStorage: "A" }]), "not-proven");
  assert.equal(assessSyntheticStorage([proof("A"), { ...proof("B"), beforeCookie: "native_probe=A" }]), "not-proven");
});
test("page continuity detects re-created pages, lost drafts and lost scroll positions", () => {
  const sample = profile => ({ profile, session: `session-${profile}`, draft: `draft-${profile}`, scrollY: 240,
    storage: profile, cookie: `native_probe=${profile}` });
  assert.equal(assessPageContinuity(["A", "B", "A", "B"].map(sample)), "passed-window-activation-only");
  for (const changed of [{ session: "new" }, { draft: "" }, { scrollY: 0 }, { storage: "A" }]) {
    assert.equal(assessPageContinuity([sample("A"), sample("B"), sample("A"), { ...sample("B"), ...changed }]), "not-proven");
  }
});
test("CLI rejects output under a source alias before creating it", async () => temporary(async directory => {
  const source = path.join(directory, "source"), alias = path.join(directory, "alias");
  await mkdir(source);
  await symlink(source, alias, "dir");
  const nested = path.join(alias, "must-not-create");
  const result = spawnSync(process.execPath, [path.join(root, "scripts/probe-native-host.mjs"), "--mode", "inspect",
    "--engine", source, "--runtime-manifest", "unused", "--extension-source", source,
    "--variant", "local-9000", "--output", nested], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /disjoint/);
  await assert.rejects(access(nested), { code: "ENOENT" });
}));
test("Windows observer compiles for x64 with warnings treated as errors", {
  skip: process.platform === "win32" || spawnSync("x86_64-w64-mingw32-gcc", ["--version"]).status !== 0,
}, async () => temporary(async directory => {
  const binary = path.join(directory, "probe.exe");
  execute("x86_64-w64-mingw32-gcc", ["-std=c11", "-Wall", "-Wextra", "-Werror", "-municode",
    path.join(nativeSource, "probe-windows.c"), "-o", binary, "-luser32", "-lgdi32"]);
  assert.equal((await readFile(binary)).subarray(0, 2).toString(), "MZ");
}));
test("AppKit host and observer report actual process/window ownership and graceful termination", {
  skip: process.platform !== "darwin", timeout: 30000,
}, async () => temporary(async directory => {
  const helper = path.join(directory, "host");
  const library = path.join(directory, "observer.dylib");
  const source = path.join(nativeSource, "probe-macos.m");
  const flags = ["-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations",
    "-framework", "AppKit", "-framework", "CoreGraphics"];
  execute("clang", [...flags, source, "-o", helper]);
  execute("clang", ["-dynamiclib", "-DPROBE_OBSERVER", ...flags, source, "-o", library]);
  execute("codesign", ["--force", "--sign", "-", library]);
  const hostSnapshot = path.join(directory, "host.json");
  const observerSnapshot = path.join(directory, "observer.json");
  const child = spawn(helper, ["host", hostSnapshot], { env: {
    ...process.env, DYLD_INSERT_LIBRARIES: library,
    NIUNIU_NATIVE_PROBE_SNAPSHOT: observerSnapshot, NIUNIU_NATIVE_PROBE_PROFILE: "A",
  }, stdio: ["ignore", "pipe", "pipe"] });
  let errors = "";
  let peer;
  let peerExited;
  child.stderr.on("data", data => { errors += data; });
  const exited = new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal })));
  try {
    let snapshot;
    for (let index = 0; index < 100; index++) {
      try {
        const value = JSON.parse(await readFile(observerSnapshot, "utf8"));
        if (value.windows.some(window => window.topLevel && window.visible)) { snapshot = value; break; }
      } catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
      assert.equal(child.exitCode, null, errors);
      await pause(100);
    }
    assert.ok(snapshot, errors || "Native observer never reported a visible host");
    assert.equal(snapshot.pid, child.pid);
    assert.equal(snapshot.profile, "A");
    assert.ok(snapshot.windows.some(window => window.contentViewClass && window.parentId === 0));
    const inventory = JSON.parse(execute(helper, ["inventory", String(child.pid)]));
    assert.ok(inventory.some(window => window.pid === child.pid && window.topLevel));
    const peerSnapshot = path.join(directory, "peer.json");
    peer = spawn(helper, ["host", peerSnapshot], { stdio: ["ignore", "ignore", "pipe"] });
    peer.stderr.on("data", data => { errors += data; });
    peerExited = new Promise(resolve => peer.once("exit", (code, signal) => resolve({ code, signal })));
    let peerWindow;
    for (let index = 0; index < 100; index++) {
      try {
        const candidate = JSON.parse(await readFile(peerSnapshot, "utf8")).windows.find(window => window.topLevel && window.visible);
        // AppKit can publish visible before WindowServer publishes ownership.
        // Wait for the same real window in both inventories before probing it.
        if (candidate) {
          const inventory = JSON.parse(execute(helper, ["inventory", String(peer.pid)]));
          if (inventory.some(window => window.pid === peer.pid && window.id === candidate.id && window.visible)) {
            peerWindow = candidate;
            break;
          }
        }
      } catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
      assert.equal(peer.exitCode, null, errors);
      await pause(100);
    }
    assert.ok(peerWindow, "peer host has a real visible window");
    await writeFile(`${observerSnapshot}.attach-request.json`, JSON.stringify({
      requestId: "peer-test", hostPid: peer.pid, hostWindowId: peerWindow.id,
    }));
    let attachment;
    for (let index = 0; index < 100; index++) {
      attachment = JSON.parse(await readFile(observerSnapshot, "utf8")).crossProcessAttachment;
      if (attachment?.requestId === "peer-test") break;
      await pause(100);
    }
    assert.ok(attachment, "observer executed the public AppKit peer lookup");
    assert.equal(attachment.callerPid, child.pid);
    assert.equal(attachment.peerOwnerVerified, true);
    assert.equal(attachment.ownWindowLookupSucceeded, true, "own-process lookup is a positive control");
    assert.equal(attachment.peerWindowObjectResolved, false, "a WindowServer ID does not resolve a foreign NSWindow");
    assert.equal(attachment.peerContentViewResolved, false);
    assert.equal(attachment.attachPerformed, false, "no window is hidden or moved when there is no foreign object");
    assert.equal(attachment.status, "blocked-foreign-window-object-unavailable");
    await writeFile(`${peerSnapshot}.stop`, "stop\n");
    assert.deepEqual(await Promise.race([peerExited, pause(5000).then(() => { throw new Error("Peer failed to terminate"); })]),
      { code: 0, signal: null });
    await writeFile(`${hostSnapshot}.stop`, "stop\n");
    const exit = await Promise.race([exited, pause(5000).then(() => { throw new Error("Host failed to terminate"); })]);
    assert.deepEqual(exit, { code: 0, signal: null });
    const final = JSON.parse(await readFile(observerSnapshot, "utf8"));
    assert.equal(final.phase, "application-will-terminate");
  } finally {
    if (peer && peer.exitCode === null && peer.signalCode === null) { peer.kill("SIGKILL"); await peerExited; }
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
  }
}));
