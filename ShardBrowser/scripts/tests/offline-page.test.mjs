import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { productionSource } from "./helpers/chat-scroll-source.mjs";

const code = await productionSource();
const load = (context, ...names) => {
  vm.createContext(context);
  vm.runInContext(names.map(name => {
    assert(code.functions.has(name), name);
    return code.functions.get(name);
  }).join("\n"), context);
  return context;
};

function syncFixture(online = true) {
  let now = 0, calls = 0;
  const timers = [];
  const state = {
    enabled: true, ready: true, busy: false, accountId: "123456789@c.us",
    activeId: "987654321@c.us", url: "https://fixture.invalid",
    dirty: { note: { key: "note", value: { note: "unsent" } } },
    failures: 0, retryAt: 0,
  };
  const context = load({
    navigator: { onLine: online }, runtimeState: { invalidated: false },
    remoteSync: state, Date: { now: () => now }, Math,
    clearTimeout() {}, setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    updateSyncStatus() {}, applyRemoteSnapshot() {},
    chatExporter: { backupStatus() {} },
    refreshSyncIdentity: async () => { calls++; },
    extensionRequest: async () => ({ ok: true, initialized: true }),
  }, "runRemoteSync");
  return { context, state, timers, calls: () => calls, advance: value => { now = value; } };
}

test("disconnected shell without an active conversation does not self-poll the whole DOM", () => {
  const scheduled = [];
  const context = {
    navigator: { onLine: false }, runtimeState: { invalidated: false },
    conversationPositionController: null,
    document: { hidden: false, querySelector: () => ({}) },
    readJson() {}, messageText() {}, currentConversation: () => ({ key: "" }),
    updateAutoTranslationConversation: () => false, findMessageNodes: () => [],
    lastConversationKey: "", lastPaintedConversationKey: "",
    autoTranslationConversationGeneration: 1, AUTO_TRANSLATION_SETTLE_MS: 180,
    translationEnabled: () => false,
    scheduleScan: (...args) => scheduled.push(args),
  };
  for (const name of [
    "renderTranslationFloatingClock", "renderQuickScrollControls", "normalizeTranslationDisplays",
    "scanComposerInputControls", "restoreCachedTranslations", "addMessageAction", "scanAutoAi",
    "scanVoiceMessages", "updateArchivedHistoryView", "updateCurrentContactStats", "scheduleContactScan",
  ]) context[name] = () => {};
  load(context, "scanMessages").scanMessages();
  assert.deepEqual(scheduled, [], "no conversation can settle; wait for mutation or the bounded fallback");
});

test("offline sync leaves cached identity and unsent local changes intact and performs no requests", async () => {
  const f = syncFixture(false);
  const dirty = JSON.stringify(f.state.dirty);
  for (let n = 0; n < 15; n++) await f.context.runRemoteSync();
  assert.equal(f.calls(), 0);
  assert.equal(JSON.stringify(f.state.dirty), dirty);
  assert.equal(f.state.ready, true);
  assert.equal(f.state.activeId, "987654321@c.us");
  assert.equal(f.state.busy, false);
  assert.match(f.state.status, /离线/);
  assert.equal(f.timers.length, 0);
});

test("transport failures while navigator remains online back off instead of retrying every poll", async () => {
  const f = syncFixture();
  let attempts = 0;
  f.context.extensionRequest = async () => { attempts++; throw Error("Failed to fetch"); };
  for (let now = 0; now < 60000; now += 1000) {
    f.advance(now);
    await f.context.runRemoteSync();
  }
  assert(attempts >= 3 && attempts <= 4, `requests in 60 seconds: ${attempts}`);
  assert.equal(f.state.dirty.note.value.note, "unsent");
  assert.equal(f.state.busy, false);
});

test("successful sync resets failure backoff without losing newly staged data", async () => {
  const f = syncFixture();
  f.state.failures = 3;
  f.state.retryAt = 100;
  f.advance(101);
  f.context.extensionRequest = async () => {
    f.state.dirty.newer = { key: "newer", value: { note: "edited during request" } };
    return { ok: true, initialized: true };
  };
  await f.context.runRemoteSync();
  assert.equal(f.state.failures, 0);
  assert.equal(f.state.retryAt, 0);
  assert.equal(f.state.dirty.newer.value.note, "edited during request");
});

test("offline automatic translation retains its queue and resumes when connectivity returns", async () => {
  let processed = 0;
  const queued = [{ node: { isConnected: true }, conversationKey: "chat", conversationGeneration: 1 }];
  const context = load({
    navigator: { onLine: false }, runtimeState: { invalidated: false },
    autoTranslationQueue: queued, autoTranslationQueued: new WeakSet(),
    currentConversation: () => ({ key: "chat" }), autoTranslationConversationGeneration: 1,
    translationUsesSyncConnection: () => false, activeAutoTranslationCounts: new Map(),
    AUTO_TRANSLATION_CONCURRENCY: 4,
    processAutoTranslationEntry: async () => { processed++; },
  }, "processAutoTranslationQueue");
  context.processAutoTranslationQueue();
  assert.equal(processed, 0);
  assert.equal(queued.length, 1);
  context.navigator.onLine = true;
  context.processAutoTranslationQueue();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(processed, 1);
  assert.equal(queued.length, 0);
  assert.equal(context.activeAutoTranslationCounts.size, 0);
});

test("offline automatic AI and connection probes do not enumerate messages or issue requests", async () => {
  let requests = 0;
  const context = load({
    navigator: { onLine: false }, runtimeState: { invalidated: false },
    autoAiRunning: false, aiConfig: { autoTranslateIncoming: true, requestMode: "docker" },
    connectionStatusBusy: false, renderConnectionLights() {},
    remoteSync: { accountId: "123456789@c.us" },
    chatExporter: { settings: () => ({ backup: {} }) },
    extensionRequest: async () => { requests++; return { ok: true }; },
  }, "scanAutoAi", "refreshConnectionLights");
  context.scanAutoAi({ find() { throw Error("enumerated offline messages"); } });
  await context.refreshConnectionLights();
  assert.equal(requests, 0);
});

test("connection events coalesce recovery and do not clear cached contacts or queued edits", () => {
  const f = syncFixture(false);
  let scans = 0;
  f.context.scheduleScan = () => { scans++; };
  f.context.refreshConnectionLights = () => {};
  f.context.renderConnectionLights = () => {};
  f.context.window = { setTimeout: f.context.setTimeout };
  vm.runInContext(code.functions.get("handleConnectionChange"), f.context);
  f.context.handleConnectionChange();
  assert.equal(f.state.activeId, "987654321@c.us");
  assert.equal(f.state.dirty.note.value.note, "unsent");
  f.state.failures = 4;
  f.state.retryAt = 60000;
  f.context.navigator.onLine = true;
  f.context.handleConnectionChange();
  assert.equal(f.state.failures, 0);
  assert.equal(f.state.retryAt, 0);
  assert.equal(f.timers.length, 1);
  assert(f.timers[0].ms >= 250 && f.timers[0].ms <= 1250);
  assert.equal(scans, 1);
});

function requestFixture() {
  let callback, sends = 0;
  const listeners = new EventTarget();
  const pending = new Set();
  const context = load({
    navigator: { onLine: true }, runtimeState: { invalidated: false },
    window: listeners, pendingExtensionRequests: pending, setTimeout, clearTimeout,
    extensionRuntime: () => ({ sendMessage(message, done) { sends++; callback = done; } }),
    invalidateExtension() { throw Error("network failure must not invalidate the extension"); },
    extensionRequestError: error => error,
  }, "extensionRequest");
  return { context, listeners, pending, sends: () => sends, reply: value => callback(value) };
}

test("disconnect releases pending translation immediately, ignores late replies and permits retry", async () => {
  const f = requestFixture();
  const waiting = f.context.extensionRequest({ type: "shardx-translate" }, 200);
  const rejected = assert.rejects(waiting, /网络离线/);
  f.context.navigator.onLine = false;
  f.listeners.dispatchEvent(new Event("offline"));
  await rejected;
  assert.equal(f.pending.size, 0);
  f.reply({ ok: true, result: "late" });
  assert.equal(f.context.runtimeState.invalidated, false);
  await assert.rejects(f.context.extensionRequest({ type: "shardx-ai" }, 200), /网络离线/);
  assert.equal(f.sends(), 1, "new offline work never reaches the background");
  f.context.navigator.onLine = true;
  const retry = f.context.extensionRequest({ type: "shardx-translate" }, 200);
  f.reply({ ok: true, result: "recovered" });
  assert.equal((await retry).result, "recovered");
  assert.equal(f.pending.size, 0);
});

test("disconnect does not cancel durable local saves or cached reads", async () => {
  const f = requestFixture();
  f.context.navigator.onLine = false;
  for (const type of ["shardx-sync-stage", "shardx-sync-bootstrap", "shardx-sync-status"]) {
    const saved = f.context.extensionRequest({ type }, 200);
    f.listeners.dispatchEvent(new Event("offline"));
    assert.equal(f.pending.size, 1);
    f.reply({ ok: true });
    assert.equal((await saved).ok, true);
  }
  assert.equal(f.sends(), 3);
  assert.equal(f.pending.size, 0);
});
