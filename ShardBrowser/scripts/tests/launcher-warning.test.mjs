import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
const { JSDOM } = createRequire(import.meta.url)("jsdom");
const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost/" });
for (const key of ["window", "document", "localStorage"]) globalThis[key] = dom.window[key];
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const directory = await mkdtemp(fileURLToPath(new URL(".launcher-warning-", import.meta.url)));
test.after(() => rm(directory, { recursive: true, force: true }));
const result = await build({
  stdin: {
    contents: `export { useLauncherWarning } from './shared/hooks/useLauncherWarning'; export { useToastStore } from './shared/model/toast'; export { useLang, translate } from './shared/i18n';`,
    resolveDir: fileURLToPath(new URL("../../src", import.meta.url)), loader: "tsx",
  },
  bundle: true, write: false, format: "esm", platform: "node", packages: "external",
  plugins: [{ name: "launcher-event-fixture", setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/event$/ }, () => ({ path: "event", namespace: "test-event" }));
    builder.onLoad({ filter: /.*/, namespace: "test-event" }, () => ({
      contents: `export const listen = async (name, handler) => { globalThis.__launchWarning = handler; return () => { delete globalThis.__launchWarning; }; };`,
    }));
  } }],
});
const modulePath = path.join(directory, "warning.mjs");
await writeFile(modulePath, result.outputFiles[0].text);
const { useLauncherWarning, useToastStore, useLang, translate } = await import(pathToFileURL(modulePath).href);
function Harness() { useLauncherWarning(); return null; }

test("launch fallback toasts use the selected language and preserve the correct warning", async () => {
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(Harness)));
    for (const language of ["zh", "en"]) {
      useLang.getState().setLang(language);
      for (const key of ["launcherWarning.proxyAutoTimezoneFallback", "launcherWarning.proxyLocationFallback",
        "launcherWarning.udpProbeUnavailable", "launcherWarning.cachedNetworkConfig"]) {
        globalThis.__launchWarning({ payload: key });
        const item = useToastStore.getState().items.at(-1);
        assert.equal(item.kind, "info");
        assert.equal(item.text, translate(language, key));
        assert.notEqual(item.text, key);
        assert(!item.text.includes(" / "), "one selected language, not a bilingual error paragraph");
        if (key.endsWith("proxyLocationFallback")) assert(!item.text.includes("Asia/Shanghai"));
      }
    }
    globalThis.__launchWarning({ payload: "Actual launch failure" });
    assert.equal(useToastStore.getState().items.at(-1).kind, "err");
  } finally {
    await act(async () => root.unmount());
    assert.equal(globalThis.__launchWarning, undefined);
    useToastStore.setState({ items: [] });
  }
});
