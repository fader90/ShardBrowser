import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { transform } from "esbuild";

const colorSource = await readFile(new URL("../../src/pages/workspace/pageLatency.ts", import.meta.url), "utf8");
const colorModule = await transform(colorSource, { loader: "ts", format: "esm" });
const { pageLatencyHue } = await import(`data:text/javascript;base64,${Buffer.from(colorModule.code).toString("base64")}`);

test("latency colors use green strictly below 500ms and progressively redder hues above it", () => {
  for (const [ms, hue] of [[0, 142], [499, 142], [500, 48], [1000, 36], [1500, 24], [2000, 12], [2500, 0], [10000, 0]]) {
    assert.equal(pageLatencyHue({ status: "ok", ms }), hue, `${ms}ms`);
  }
  assert.equal(pageLatencyHue({ status: "timeout" }), 0);
  for (const sample of [null, { status: "unavailable" }, { status: "stale", ms: 120 }, { status: "ok", ms: -1 }, { status: "ok", ms: NaN }, { status: "ok", ms: Infinity }]) {
    assert.equal(pageLatencyHue(sample), null, "missing or invalid measurements stay neutral");
  }
});

const expression = await readFile(new URL("../../src-tauri/src/native_host/page_latency.js", import.meta.url), "utf8");
function fixture({ protocol = "https:", visible = true, failure, navigate = false, status = 200 } = {}) {
  const calls = [];
  const location = { href: `${protocol}//selected.test/private?token=not-probed`, protocol };
  let elapsed = 100, timeout, cleared = false;
  const context = vm.createContext({
    location, document: { visibilityState: visible ? "visible" : "hidden" },
    URL, AbortController, Date: { now: () => 123456 },
    performance: { now: () => elapsed },
    setTimeout(callback, delay) { assert.equal(delay, 5000); timeout = callback; return 1; },
    clearTimeout(id) { assert.equal(id, 1); cleared = true; },
    async fetch(url, options) {
      calls.push({ url, options });
      if (failure === "timeout") { timeout(); throw Error("aborted"); }
      if (failure) throw Error("CSP or transport failure");
      elapsed += 137.4;
      if (navigate) location.href = "https://other.test/";
      return { status };
    },
  });
  return { run: () => vm.runInContext(expression, context), calls, cleared: () => cleared };
}
test("page latency measures browser HEAD response, not IPC, and omits page query/token", async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.ms, 137);
  assert.equal(result.status, "ok");
  assert.equal(result.measuredAt, 123456);
  assert.equal(f.calls[0].url, "https://selected.test/");
  assert.equal(f.calls[0].options.method, "HEAD");
  assert.equal(f.calls[0].options.cache, "no-store");
  assert.equal(f.calls[0].options.redirect, "error");
  assert.equal(f.calls[0].options.credentials, "omit", "latency probes do not transmit saved site cookies");
  assert.equal(f.cleared(), true);
});
test("HTTP rejection still measures a real response rather than declaring connectivity green", async () => {
  const result = await fixture({ status: 405 }).run();
  assert.equal(result.status, "ok");
  assert.equal(result.httpStatus, 405);
  assert.equal(result.ms, 137);
});
test("timeout and blocked requests never produce a fabricated millisecond value", async () => {
  for (const [failure, status] of [["timeout", "timeout"], ["blocked", "unavailable"]]) {
    const f = fixture({ failure });
    const result = await f.run();
    assert.equal(result.status, status);
    assert.equal(result.ms, undefined);
    assert.equal(f.cleared(), true);
  }
});
test("internal/hidden pages do not send requests; navigation invalidates a running probe", async () => {
  for (const input of [{ protocol: "chrome:" }, { visible: false }]) {
    const f = fixture(input);
    assert.notEqual((await f.run()).status, "ok");
    assert.equal(f.calls.length, 0);
  }
  const result = await fixture({ navigate: true }).run();
  assert.equal(result.status, "stale");
  assert.equal(result.ms, undefined);
});
