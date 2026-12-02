import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseLayerArgs, validateLayerBinding, assessLayerBridge, isHeartbeatExpiryDetach } from "../probe-macos-layer-bridge.mjs";

const snapshot = (profile, pid) => ({ profile, pid, session: `session-${profile}`, generation: 1,
  contextId: 100 + pid, viewport: [0, 0, 1200, 800], sourceWindowId: 1000 + pid, timestamp: Date.now() });
const request = source => ({ profile: source.profile, pid: source.pid, session: source.session, generation: 1 });
function evidence() {
  const sources = [snapshot("A", 10), snapshot("B", 20)];
  const cycles = Array.from({ length: 10 }, (_, i) => {
    const source = sources[i % 2];
    return { sequence: i + 1, appliedSequence: i + 1, profile: source.profile, sourcePid: source.pid,
      session: source.session, contextId: source.contextId, nativeLayerAttached: true,
      image: { samples: 100, [source.profile]: 80, pixelDigest: `pixels-${i}` } };
  });
  return { sources, cycles, inventory: sources.map(s => ({ pid: s.pid, id: s.sourceWindowId, visible: false })),
    nativeInput: Array.from({ length: 4 }, () => ({ passed: true })), staleHostRejected: true,
    restoration: [{ passed: true }, { passed: true }] };
}

test("layer probe defaults to 10 rebinds but never silently retires source windows", () => {
  assert.deepEqual(parseLayerArgs(["--help"]), { help: true });
  assert.deepEqual(parseLayerArgs(["--engine-lock", "/lock", "--output", "/new"]),
    { cycles: 10, retire: false, capture: true, lock: "/lock", output: "/new" });
  assert.equal(parseLayerArgs(["--engine-lock", "/lock", "--output", "/new", "--retire-source-windows"]).retire, true);
});
test("probe arguments reject unknown, duplicate, incomplete and unbounded work", () => {
  for (const args of [[], ["--engine-lock"], ["--help", "--output", "/x"], ["--cycles", "11"],
    ["--cycles", "Infinity"], ["--cycles", "2.5"], ["--retire-source-windows", "--retire-source-windows"]]) {
    assert.throws(() => parseLayerArgs(args));
  }
  assert.throws(() => parseLayerArgs(["--output", "/one", "--output", "/two"]), /Duplicate/);
});
test("heartbeat expiry uses stable detached binding fields", () => {
  const detached = { sequence: 12, appliedSequence: 0, sourcePid: 0, contextId: 0, nativeLayerAttached: false };
  assert.equal(isHeartbeatExpiryDetach(detached, 12), true);
  assert.equal(isHeartbeatExpiryDetach({ ...detached, rejection: "transient-text-overwritten" }, 12), true);
  assert.equal(isHeartbeatExpiryDetach({ ...detached, sourcePid: 42 }, 12), false);
  assert.equal(isHeartbeatExpiryDetach(detached, 11), false);
});
test("windowless mode is explicit and incompatible with retiring existing source windows", () => {
  assert.equal(parseLayerArgs(["--engine-lock", "/lock", "--output", "/new", "--windowless"]).windowless, true);
  assert.throws(() => parseLayerArgs(["--engine-lock", "/lock", "--output", "/new", "--windowless", "--retire-source-windows"]));
});
test("probe can reproduce production navigation after initial blank creation", () => {
  assert.equal(parseLayerArgs(["--engine-lock", "/lock", "--output", "/new",
    "--windowless", "--embedded", "--initial-blank"]).initialBlank, true);
});
test("native layer bindings require the actual process, profile, session and generation", () => {
  const s = snapshot("A", 10), r = request(s);
  assert.equal(validateLayerBinding(r, s), true);
  for (const change of [{ pid: 20 }, { pid: "10" }, { pid: -1 }, { profile: "B" },
    { session: "old" }, { session: "" }, { generation: 0 }, { generation: 2 }]) {
    assert.equal(validateLayerBinding({ ...r, ...change }, s), false);
  }
});
test("invalid, stale and non-finite compositor descriptors are rejected", () => {
  const s = snapshot("A", 10), r = request(s);
  for (const change of [{ contextId: 0 }, { contextId: 0x100000000 }, { contextId: "110" },
    { generation: 2 }, { viewport: [0, 0, 1, Infinity] }, { viewport: [0, 0, 0, 10] },
    { viewport: [0, 0, 10, -1] }, { viewport: [0, 0, "1200", 800] }, { viewport: null },
    { timestamp: Date.now() - 3000 }, { timestamp: Date.now() + 10000 }, { timestamp: "fresh" },
    { timestamp: NaN }, { timestamp: true }, { generation: true }, { contextId: true }]) {
    assert.equal(validateLayerBinding(r, { ...s, ...change }), false);
  }
  assert.equal(validateLayerBinding(null, null), false);
});
test("10 genuine rebind acknowledgements and pixel checks still reject hidden main windows", () => {
  const result = assessLayerBridge(evidence());
  assert.equal(result.nativeLayerRebinds, 10);
  assert.equal(result.compositorPixelsVerified, true);
  assert.equal(result.liveFrameUpdatesVerified, true);
  assert.equal(result.hiddenBrowserMainFrames, 2);
  assert.equal(result.reason, "original-browser-main-frames-still-exist");
  assert.equal(result.singleWindowAccepted, false);
  assert.equal(result.productionReady, false);
});
test("different context, process, session, profile or sequence never counts as a completed switch", () => {
  for (const change of [{ contextId: 999 }, { sourcePid: 999 }, { session: "old" }, { profile: "B" },
    { nativeLayerAttached: false }, { appliedSequence: 0 }, { sequence: 500 }]) {
    const report = evidence();
    Object.assign(report.cycles[0], change);
    assert.equal(assessLayerBridge(report).nativeLayerRebinds, 0);
  }
});
test("one missing screenshot or wrong profile pixels fails compositor verification", () => {
  for (const image of [undefined, { samples: 0, A: 0 }, { samples: 100, A: 0, B: 90 }]) {
    const report = evidence();
    report.cycles[0].image = image;
    assert.equal(assessLayerBridge(report).compositorPixelsVerified, false);
  }
});
test("a static captured image does not prove continuing native frame updates", () => {
  const report = evidence();
  for (const cycle of report.cycles) cycle.image.pixelDigest = cycle.profile;
  assert.equal(assessLayerBridge(report).compositorPixelsVerified, true);
  assert.equal(assessLayerBridge(report).liveFrameUpdatesVerified, false);
});
test("window inventory matches source ownership and historical main-frame ID, not visibility alone", () => {
  const report = evidence();
  report.inventory = [{ pid: 10, id: 1010, visible: true }, { pid: 20, id: 9999, visible: false },
    { pid: 100, id: 1020, visible: false }];
  const result = assessLayerBridge(report);
  assert.equal(result.browserMainFramesRemaining, 1);
  assert.equal(result.hiddenBrowserMainFrames, 0);
});
test("a recreated large main frame is counted even after its original window ID changes", () => {
  const report = evidence();
  report.inventory = [{ pid: 10, id: 9876, visible: false, layer: 0, bounds: { Width: 1200, Height: 950 } },
    { pid: 20, id: 9877, visible: false, layer: 0, bounds: { Width: 1, Height: 1 } }];
  assert.equal(assessLayerBridge(report).browserMainFramesRemaining, 1);
  assert.equal(assessLayerBridge(report).hiddenBrowserMainFrames, 1);
});
test("only positively identified non-web text-input helper windows are excluded", () => {
  const report = evidence();
  const helper = { pid: 10, id: 9876, visible: false, layer: 0,
    bounds: { Width: 500, Height: 500 }, nativeClass: "TUINSWindow", hasWebContent: false };
  report.inventory = [helper];
  assert.equal(assessLayerBridge(report).browserMainFramesRemaining, 0);
  for (const change of [{ hasWebContent: true }, { hasWebContent: 0 }, { nativeClass: "UnknownWindow" }]) {
    report.inventory = [{ ...helper, ...change }];
    assert.equal(assessLayerBridge(report).browserMainFramesRemaining, 1);
  }
});
test("windowless evidence needs each real source main window to remain unallocated", () => {
  const report = evidence();
  report.windowlessRequested = true;
  for (const cycle of report.cycles) cycle.sourceSnapshots = report.sources.map(source => ({
    ...source, currentSourceWindowId: -1,
    nativeWindows: [{ class: "BrowserNativeWidgetWindow", id: -1 }],
  }));
  assert.equal(assessLayerBridge(report).sourceMainWindowsUnallocated, true);
  report.cycles[5].sourceSnapshots[1].currentSourceWindowId = 123;
  assert.equal(assessLayerBridge(report).sourceMainWindowsUnallocated, false);
});
test("every switch inventory is checked, not only the final snapshot", () => {
  const report = evidence();
  report.inventory = [];
  for (const cycle of report.cycles) {
    cycle.pid = 30;
    cycle.inventory = [{ pid: 30, id: 1030, layer: 0, bounds: { Width: 960, Height: 640 } }];
  }
  assert.equal(assessLayerBridge(report).mainWindowCountAlwaysOne, true);
  report.cycles[0].inventory.push({ pid: 10, id: 9876, visible: false, layer: 0,
    bounds: { Width: 1200, Height: 950 } });
  const result = assessLayerBridge(report);
  assert.equal(result.mainWindowCountAlwaysOne, false);
  assert.equal(result.maxBrowserMainFramesDuringSwitching, 1);
});
test("initial focus selections do not count toward the 100 native rebind cycles", () => {
  const report = evidence();
  report.selectionSequenceBase = 2;
  assert.equal(assessLayerBridge(report).nativeLayerRebinds, 0);
  for (const cycle of report.cycles) { cycle.sequence += 2; cycle.appliedSequence += 2; }
  assert.equal(assessLayerBridge(report).nativeLayerRebinds, 10);
});
test("no remaining main frame or an empty report never unlocks product acceptance", () => {
  for (const report of [{}, { ...evidence(), inventory: [] }]) {
    assert.equal(assessLayerBridge(report).productionReady, false);
    assert.equal(assessLayerBridge(report).singleWindowAccepted, false);
  }
});
test("input method invocation acknowledgement alone cannot certify document input or rollback", () => {
  const report = evidence();
  report.nativeInput[0].passed = false;
  report.restoration[1].passed = false;
  report.staleHostRejected = false;
  const result = assessLayerBridge(report);
  assert.equal(result.nativeTextMethodsPassed, false);
  assert.equal(result.sourceRestorationPassed, false);
  assert.equal(result.staleHostRejected, false);
});
test("restored native-window pixels and heartbeat expiry/recovery require their own observations", () => {
  const report = evidence();
  let result = assessLayerBridge(report);
  assert.equal(result.restoredWindowPixelsVerified, false);
  assert.equal(result.sourceHeartbeatExpiryDetaches, false);
  assert.equal(result.sourceHeartbeatRecoveryPassed, false);
  report.restoration = ["A", "B"].map(profile => ({ profile, passed: true, image: { samples: 100, [profile]: 80 } }));
  report.heartbeatExpiry = { passed: true };
  report.heartbeatRecovery = { passed: true };
  result = assessLayerBridge(report);
  assert.equal(result.restoredWindowPixelsVerified, true);
  assert.equal(result.sourceHeartbeatExpiryDetaches, true);
  assert.equal(result.sourceHeartbeatRecoveryPassed, true);
  assert.equal(result.productionReady, false);
});
test("native probe compiles both paths and inventories the actual calling process", {
  skip: process.platform !== "darwin" ? "macOS compiler/runtime required" : false,
}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "shardx-layer-compile-"));
  const source = fileURLToPath(new URL("../native-host/probe-macos-layer-bridge.m", import.meta.url));
  const flags = ["-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations",
    "-framework", "AppKit", "-framework", "QuartzCore", "-framework", "ImageIO"];
  try {
    for (const [name, extra] of [["host", []], ["observer.dylib", ["-dynamiclib", "-DLAYER_BRIDGE_OBSERVER"]]]) {
      const result = spawnSync("clang", [...extra, ...flags, source, "-o", path.join(directory, name)], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
    }
    const result = spawnSync(path.join(directory, "host"), ["inventory", String(process.pid)], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Array.isArray(JSON.parse(result.stdout)));
    const missing = spawnSync(path.join(directory, "host"), ["image", path.join(directory, "missing.png")]);
    assert.equal(missing.status, 3);
    const shortcuts = path.join(directory, "shortcuts");
    const compiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-shortcuts.m", import.meta.url)), "-o", shortcuts], { encoding: "utf8" });
    assert.equal(compiled.status, 0, compiled.stderr);
    const routed = spawnSync(shortcuts, [], { encoding: "utf8" });
    assert.equal(routed.status, 0, routed.stderr);
    assert.equal(routed.stdout.trim(), "native edit shortcut routing passed");
    const clipboardQueue = path.join(directory, "clipboard-queue");
    const clipboardCompiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-clipboard-queue.m", import.meta.url)), "-o", clipboardQueue], { encoding: "utf8" });
    assert.equal(clipboardCompiled.status, 0, clipboardCompiled.stderr);
    const queuedClipboard = spawnSync(clipboardQueue, [], { encoding: "utf8" });
    assert.equal(queuedClipboard.status, 0, queuedClipboard.stderr);
    assert.match(queuedClipboard.stdout, /native clipboard queue waited for renderer selection and preserved rapid copy-cut-paste order/);
    const keyboard = path.join(directory, "keyboard");
    const keyboardCompiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-keyboard.m", import.meta.url)), "-o", keyboard], { encoding: "utf8" });
    assert.equal(keyboardCompiled.status, 0, keyboardCompiled.stderr);
    const keyboardResult = spawnSync(keyboard, [], { encoding: "utf8" });
    assert.equal(keyboardResult.status, 0, keyboardResult.stderr);
    assert.match(keyboardResult.stdout, /native keydown\/keyup, Enter, Tab, arrows, delete, text and IME operation bundling passed/);
    const sourceFocus = path.join(directory, "source-focus");
    const sourceFocusCompiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-source-focus.m", import.meta.url)), "-o", sourceFocus], { encoding: "utf8" });
    assert.equal(sourceFocusCompiled.status, 0, sourceFocusCompiled.stderr);
    const sourceFocusResult = spawnSync(sourceFocus, [], { encoding: "utf8", timeout: 10000 });
    assert.equal(sourceFocusResult.status, 0, sourceFocusResult.stderr);
    assert.match(sourceFocusResult.stdout, /windowless input preserved text without source activation; ordinary windows retained activation/);
    const scroll = path.join(directory, "scroll");
    const scrollCompiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-scroll.m", import.meta.url)), "-o", scroll], { encoding: "utf8" });
    assert.equal(scrollCompiled.status, 0, scrollCompiled.stderr);
    const scrollResult = spawnSync(scroll, [], { encoding: "utf8" });
    assert.equal(scrollResult.status, 0, scrollResult.stderr);
    assert.match(scrollResult.stdout, /native fractional scroll, wheel ticks, phase, momentum, direction and deferred window identity passed/);
    const recovery = path.join(directory, "recovery");
    const recoveryCompiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-recovery.m", import.meta.url)), "-o", recovery], { encoding: "utf8" });
    assert.equal(recoveryCompiled.status, 0, recoveryCompiled.stderr);
    const recovered = spawnSync(recovery, [], { encoding: "utf8" });
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.match(recovered.stdout, /native heartbeat recovery reattached the bound layer; foreign sessions and explicit detach stayed detached/);
    const visibility = path.join(directory, "visibility");
    const visibilityCompiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-visibility.m", import.meta.url)), "-o", visibility], { encoding: "utf8" });
    assert.equal(visibilityCompiled.status, 0, visibilityCompiled.stderr);
    const visible = spawnSync(visibility, [], { encoding: "utf8" });
    assert.equal(visible.status, 0, visible.stderr);
    assert.match(visible.stdout, /native visibility passed: detach, late frame, underlying clicks, focus, restart, route hide, expiry\/recovery, destroy/);
    const exitHost = path.join(directory, "exit-host");
    const exitCompiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-exit.m", import.meta.url)), "-o", exitHost], { encoding: "utf8" });
    assert.equal(exitCompiled.status, 0, exitCompiled.stderr);
    for (const args of [[], ["default-delegate"]]) {
      const deferred = spawnSync(exitHost, args, { encoding: "utf8" });
      assert.equal(deferred.status, 0, deferred.stderr);
      assert.equal(deferred.stdout.trim(), "native Cocoa quit deferral passed");
    }
    const restoreHost = path.join(directory, "restore-host");
    const restoreCompiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-restoration.m", import.meta.url)), "-o", restoreHost], { encoding: "utf8" });
    assert.equal(restoreCompiled.status, 0, restoreCompiled.stderr);
    const restored = spawnSync(restoreHost, [], { encoding: "utf8" });
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(restored.stdout.trim(),
      "native session restoration kept browser main window unallocated; ordinary restoration forwarded");
    const dialogHost = path.join(directory, "dialog-host");
    const dialogCompiled = spawnSync("clang", [...flags,
      fileURLToPath(new URL("./native-host-dialogs.m", import.meta.url)), "-o", dialogHost], { encoding: "utf8" });
    assert.equal(dialogCompiled.status, 0, dialogCompiled.stderr);
    const dialogs = spawnSync(dialogHost, [], { encoding: "utf8", timeout: 30000 });
    assert.equal(dialogs.status, 0, dialogs.stderr);
    assert.equal(dialogs.stdout.trim(), "native alert confirm prompt sheets and responses passed");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
