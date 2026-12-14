const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { webcrypto } = require("node:crypto");

const root = process.env.VERIFY_EXTENSION_ROOT || path.join(__dirname, "../../src-tauri/browser-extension/shardx-web-assistant");
const content = fs.readFileSync(path.join(root, "content.js"), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));

function loadFunction(context, name) {
  const start = content.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  vm.runInContext(content.slice(start, content.indexOf("\n  }", start) + 4), context);
}

function composerFixture() {
  const composer = { text: "旧草稿", isConnected: true };
  const state = { buttons: [{}], sourceText: "", firstText: "", firstValue: {}, secondValue: {}, status: {}, signature: "auto" };
  const requests = [];
  const settings = { inputSecondaryLanguage: "es", inputQuaternaryLanguage: "zh-CN" };
  const context = vm.createContext({
    window: {}, setTimeout, clearTimeout, composerText: node => node.text,
    inputTranslationSource: () => "zh-CN", inputTranslationReverseSource: () => "es",
    inputTranslationSettings: () => settings, currentConversation: () => ({ key: "chat-1" }),
    findComposer: () => composer, composerInputStates: new Map([[composer, state]]),
    sendingComposers: new Set(), stableTranslationCacheKey: (s, t, text) => `${s}|${t}|${text}`,
    setComposerInputText: (node, text) => { node.text = text; },
    translationResultMatchesTarget: () => true,
    requestComposerTranslation: (text, source, target) => new Promise((resolve, reject) => requests.push({ text, source, target, resolve, reject })),
  });
  for (const name of ["clearComposerTranslation", "translateComposerInput"]) loadFunction(context, name);
  return { composer, state, context, requests, settings };
}

test("busy preview retains only the newest draft and never reverse-translates stale text", async () => {
  const f = composerFixture();
  const first = f.context.translateComposerInput(f.composer, f.state);
  f.composer.text = "中间草稿";
  await f.context.translateComposerInput(f.composer, f.state);
  f.composer.text = "最新草稿";
  await f.context.translateComposerInput(f.composer, f.state);
  assert.equal(f.requests.length, 1);
  f.requests[0].resolve("stale translation");
  await first; await tick();
  assert.equal(f.requests.length, 2, "latest draft must restart without another input event");
  assert.equal(f.requests[1].text, "最新草稿");
  assert.notEqual(f.state.firstValue.text, "stale translation");
  f.requests[1].resolve("latest translation"); await tick();
  assert.equal(f.requests.length, 3);
  assert.equal(f.requests[2].text, "latest translation");
  f.requests[2].resolve("最新回译"); await tick();
  assert.equal(f.state.firstText, "latest translation");
  assert.equal(f.state.secondText, "最新回译");
  assert.equal(f.state.translating, false);
  assert.equal(f.state.buttons[0].disabled, false);
});

test("queued first-line action retains its direction", async () => {
  const f = composerFixture();
  const first = f.context.translateComposerInput(f.composer, f.state);
  f.composer.text = "最新草稿";
  await f.context.translateComposerInput(f.composer, f.state, "first");
  f.requests[0].resolve("stale"); await first; await tick();
  assert.equal(f.requests.length, 2);
  f.requests[1].resolve("latest"); await tick();
  assert.equal(f.requests.length, 2, "manual first-line translation must not start a reverse request");
  assert.equal(f.state.firstText, "latest");
});

test("repeated triggers for the active draft do not duplicate forward or reverse requests", async () => {
  const f = composerFixture();
  const first = f.context.translateComposerInput(f.composer, f.state);
  await f.context.translateComposerInput(f.composer, f.state);
  f.requests[0].resolve("translation"); await tick();
  await f.context.translateComposerInput(f.composer, f.state);
  f.requests[1].resolve("reverse"); await first; await tick();
  assert.equal(f.requests.length, 2);
  assert.equal(f.state.translating, false);
});

for (const reason of ["clear", "disconnect", "chat", "language", "state-replaced", "composing", "sending"]) {
  test(`queued preview is discarded after ${reason}`, async () => {
    const f = composerFixture();
    const first = f.context.translateComposerInput(f.composer, f.state);
    f.composer.text = "新草稿";
    await f.context.translateComposerInput(f.composer, f.state);
    if (reason === "clear") f.composer.text = "";
    if (reason === "disconnect") f.composer.isConnected = false;
    if (reason === "chat") f.context.currentConversation = () => ({ key: "chat-2" });
    if (reason === "language") f.settings.inputSecondaryLanguage = "en";
    if (reason === "state-replaced") f.context.composerInputStates.delete(f.composer);
    if (reason === "composing") f.state.composing = true;
    if (reason === "sending") f.context.sendingComposers.add(f.composer);
    f.requests[0].resolve("stale");
    await first; await tick();
    assert.equal(f.requests.length, 1);
    assert.equal(f.state.firstText, "");
    assert.equal(f.state.translating, false);
  });
}

test("failed stale request still resumes latest draft once", async () => {
  const f = composerFixture();
  const first = f.context.translateComposerInput(f.composer, f.state);
  f.composer.text = "新草稿";
  await f.context.translateComposerInput(f.composer, f.state, "first");
  f.requests[0].reject(new Error("upstream failed")); await first; await tick();
  assert.equal(f.requests.length, 2);
  f.requests[1].resolve("latest"); await tick();
  assert.equal(f.state.firstText, "latest");
});

function backgroundFixture(respond) {
  const values = {}, calls = [], timeouts = [];
  const context = vm.createContext({
    URL, URLSearchParams, TextEncoder, crypto: webcrypto, performance, AbortController, AbortSignal, Blob,
    console: { info() {}, warn() {}, error() {} },
    setTimeout: (fn, ms) => { timeouts.push(ms); return setTimeout(fn, ms); }, clearTimeout,
    NIUNIU_DEPLOYMENT: { aiUrl: "http://service.test", translationUrl: "http://service.test", translationMode: "docker", token: "unit-test-token" },
    chrome: {
      runtime: { getManifest: () => JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")), onMessage: { addListener() {} } },
      storage: { local: {
        get(key, cb) { const result = typeof key === "string" ? { [key]: values[key] } : { ...key, ...values }; cb?.(result); return Promise.resolve(result); },
        set(changes, cb) { Object.assign(values, changes); cb?.(); return Promise.resolve(); },
      } },
    },
    fetch: async (address, options) => {
      const route = new URL(address).pathname, body = JSON.parse(options.body || "{}");
      calls.push({ route, body });
      const data = route === "/v1/config" ? { version: "unit-test" } : await respond(route, body);
      return { ok: true, status: 200, json: async () => data };
    },
  });
  for (const name of ["translation-guard.js", "voxcpm2.js", "background.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, name), "utf8"), context, { filename: name });
  }
  const message = { text: "请确认订单信息和数量。".repeat(65), source: "zh-CN", target: "es", accountId: "test", cache: { enabled: false } };
  return { context, calls, timeouts, message };
}

test("long Docker input goes directly to validated AI, without starting a doomed primary request", async () => {
  const f = backgroundFixture(async () => ({ text: "Hola, confirme todos los detalles del pedido." }));
  const result = await f.context.translateRouted(f.message);
  assert.equal(result, "Hola, confirme todos los detalles del pedido.");
  assert.deepEqual(f.calls.map(call => call.route), ["/v1/config", "/v1/ai/generate"]);
  assert.equal(f.calls[1].body.text, f.message.text);
  assert.ok(f.timeouts.includes(45000), "long AI requests have a targeted budget");
});

test("short Docker input retains existing translation route and global timeout", async () => {
  const f = backgroundFixture(async () => ({ text: "Hola" }));
  await f.context.translateRouted({ ...f.message, text: "你好" });
  assert.deepEqual(f.calls.map(call => call.route), ["/v1/config", "/v1/translate"]);
  assert.ok(f.timeouts.every(ms => ms === 20000));
});

test("long-text routing starts at 400 characters, leaving shorter requests unchanged", async () => {
  for (const length of [399, 400]) {
    const f = backgroundFixture(async () => ({ text: "Hola, confirme el pedido." }));
    await f.context.translateRouted({ ...f.message, text: "字".repeat(length) });
    assert.equal(f.calls[1].route, length < 400 ? "/v1/translate" : "/v1/ai/generate");
  }
});

test("long AI failure falls back once to ordinary translation without repeating failed AI work", async () => {
  const f = backgroundFixture(async route => {
    if (route === "/v1/ai/generate") throw new Error("AI unavailable");
    return { text: "Hola, confirme todos los detalles del pedido." };
  });
  await f.context.translateRouted(f.message);
  assert.deepEqual(f.calls.map(call => call.route), ["/v1/config", "/v1/ai/generate", "/v1/translate"]);
});

test("long input rejects wrong-language or missing-paragraph results across both routes", async () => {
  for (const result of ["原文没有翻译", "Hola, confirme el pedido."]) {
    const f = backgroundFixture(async () => ({ text: result }));
    await assert.rejects(f.context.translateRouted({ ...f.message, text: `${f.message.text}\n\n另外请确认地址。` }));
    assert.equal(f.calls.filter(call => call.route === "/v1/ai/generate").length, 1);
  }
});

test("concurrent identical long drafts share one upstream request; distinct drafts start asynchronously", async () => {
  const pending = [];
  const f = backgroundFixture((_route, body) => new Promise(resolve => pending.push({ body, resolve })));
  const first = f.context.translateRouted(f.message);
  const duplicate = f.context.translateRouted({ ...f.message });
  const other = f.context.translateRouted({ ...f.message, text: `${f.message.text}请确认地址。` });
  await tick();
  assert.equal(pending.length, 2);
  for (const call of pending) call.resolve({ text: "Hola, confirme todos los detalles del pedido." });
  await Promise.all([first, duplicate, other]);
  assert.equal(f.calls.filter(call => call.route === "/v1/ai/generate").length, 2);
  assert.equal(f.calls.filter(call => call.route === "/v1/translate").length, 0);
});

test("long AI result is cached only after validation", async () => {
  const f = backgroundFixture(async () => ({ text: "Hola, confirme todos los detalles del pedido." }));
  const message = { ...f.message, cache: { enabled: true } };
  await f.context.translateRouted(message);
  await f.context.translateRouted(message);
  assert.equal(f.calls.filter(call => call.route === "/v1/ai/generate").length, 1);
});

test("peso: each mention keeps its own denomination in both directions", () => {
  const { matches } = backgroundFixture().context.ShardXTranslationGuard;
  for (const [zh, es] of [
    ["2000比索", "2000 pesos"], ["1 比索", "1 peso"],
    ["2000墨西哥比索", "2,000 pesos mexicanos"],
    ["为什么提到2000菲律宾比索？", "¿Por qué menciona 2000 pesos filipinos?"],
    ["先付2000比索，再付500菲律賓比索", "Pague 2000 pesos y luego 500 pesos de Filipinas"],
    ["我在菲律宾支付2000比索", "Pagué 2000 pesos en Filipinas"],
    ["重量为2公斤，价格为2000比索", "El peso es de 2 kilos y el precio es de 2000 pesos"],
    ["重量是两公斤", "El peso es de dos kilos"],
  ]) {
    assert.equal(matches(es, "es", zh), true, es);
    assert.equal(matches(zh, "zh-CN", es), true, zh);
  }
  for (const es of ["2000 pesos FILIPINOS", "2000 pesos de Filipinas", "2000 Philippine pesos",
    "2000 pesos mexicanos", "2000 pesos (filipinos)", "2000 pesos (PHP)", "₱2000 pesos", "2000 MXN",
    "2000 dólares", "200 pesos", "pesos"]) {
    assert.equal(matches(es, "es", "2000比索"), false, es);
  }
  assert.equal(matches("2000 pesos filipinos", "es", "2000墨西哥比索"), false);
  assert.equal(matches("2000 pesos filipinos y 500 pesos", "es", "2000比索和500菲律宾比索"), false);
  assert.equal(matches("2000菲律宾比索", "zh-CN", "2000 pesos"), false);
  assert.equal(matches("2000美元", "zh-CN", "2000 pesos"), false);
  assert.equal(matches("2000比索", "zh-TW", "2000 pesos filipinos"), false);
  assert.equal(matches("2000 pesos filipinos", "es"), true, "no source: language detection only");
  assert.equal(matches("2000 pesos", "en", "2000菲律宾比索"), true, "other directions unchanged");
});

test("peso: long AI translation with an invented country falls back to verified ordinary translation", async () => {
  const f = backgroundFixture(async route => ({
    text: route === "/v1/ai/generate" ? "2000 pesos filipinos." : "2000 pesos.",
  }));
  assert.equal(await f.context.translateRouted({ ...f.message, text: f.message.text + "2000比索。" }), "2000 pesos.");
  assert.deepEqual(f.calls.map(c => c.route), ["/v1/config", "/v1/ai/generate", "/v1/translate"]);
  assert.match(f.calls[1].body.prompt, /比索.*pesos/);
});

test("peso: reject mixed denominations, repair from original once and cache only the validated text", async () => {
  const good = "Puede aplazar el pago de 2000 pesos y pagar primero 2000 pesos.";
  const bad = good.replace("pesos", "pesos filipinos");
  const f = backgroundFixture(async route => ({ text: route === "/v1/translate" ? bad : good }));
  const message = { ...f.message, text: "可以延迟支付接下来的2000比索，先支付2000比索。", cache: { enabled: true } };
  assert.equal(await f.context.translateRouted(message), good);
  assert.equal(await f.context.translateRouted(message), good);
  assert.deepEqual(f.calls.map(c => c.route), ["/v1/config", "/v1/translate", "/v1/ai/generate"]);
  assert.equal(f.calls[2].body.text, message.text);
  assert.match(f.calls[2].body.prompt, /比索.*pesos/);
});

test("peso: invalid prior cache and failed repair never yield a sendable result", async () => {
  const f = backgroundFixture(async () => ({ text: "2000 pesos filipinos" }));
  f.context.readTranslationCache = async () => "2000 pesos filipinos";
  let writes = 0;
  f.context.writeTranslationCache = async () => { writes++; };
  await assert.rejects(f.context.translateRouted({ ...f.message, text: "2000比索", cache: { enabled: true } }), /未发送/);
  assert.equal(writes, 0);
  assert.deepEqual(f.calls.map(c => c.route), ["/v1/config", "/v1/translate", "/v1/ai/generate"]);
});
