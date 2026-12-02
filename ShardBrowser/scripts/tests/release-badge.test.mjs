import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { fileURLToPath } from "node:url";

const bundle = await build({
  stdin: {
    contents: `import React from "react";
      import { createRoot } from "react-dom/client";
      import { WhatsNewGate } from "./widgets/WhatsNewGate/WhatsNewGate";
      window.mountGate = () => {
        const root = createRoot(document.getElementById("root"));
        root.render(<React.StrictMode><WhatsNewGate /></React.StrictMode>);
        return () => root.unmount();
      };`,
    resolveDir: fileURLToPath(new URL("../../src", import.meta.url)),
    loader: "tsx",
  },
  bundle: true, write: false, platform: "browser", format: "iife",
  jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' },
  plugins: [{
    name: "isolated-native-badge",
    setup(builder) {
      builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: "badge-native" }));
      builder.onLoad({ filter: /.*/, namespace: "badge-native" }, () => ({
        contents: `export const isTauri = () => window.nativeAvailable;
          export const getVersion = async () => {
            if (window.failVersion) throw new Error("version unavailable");
            return "2.1.61";
          };
          export const invoke = async command => command === "profile_list" ? [{id:"existing"}] : null;
          export const open = async () => null;
          export const save = async () => null;
          export const openPath = async () => {};
          export const UserAttentionType = {Informational: 2};
          export const getCurrentWindow = () => ({
            setBadgeCount: async count => window.badges.push({kind:"count", value:count}),
            setOverlayIcon: async icon => window.badges.push({kind:"overlay", value:icon}),
            requestUserAttention: async () => window.badges.push({kind:"attention"})
          });`,
        loader: "js",
      }));
    },
  }],
});

for (const scenario of [
  { name: "upgrade", seen: "2.1.60", unread: "1", platform: "MacIntel", native: true },
  { name: "restart", seen: "2.1.61", unread: "1", platform: "MacIntel", native: true },
  { name: "first launch", seen: null, unread: null, platform: "MacIntel", native: true },
  { name: "Windows upgrade", seen: "2.1.60", unread: "1", platform: "Win32", native: true },
  { name: "version lookup failure", seen: "2.1.60", unread: "1", platform: "MacIntel", native: true, failVersion: true },
  { name: "browser preview", seen: "2.1.60", unread: "1", platform: "MacIntel", native: false },
]) {
  test(`${scenario.name}: stale release badges clear without generating a new alert`, async () => {
    const dom = new JSDOM('<div id="root"></div>', {
      url: "https://launcher.test", runScripts: "outside-only", pretendToBeVisual: true,
    });
    try {
      const w = dom.window;
      Object.defineProperty(w.navigator, "platform", { value: scenario.platform });
      w.nativeAvailable = scenario.native;
      w.failVersion = scenario.failVersion;
      w.badges = [];
      if (scenario.seen) w.localStorage.setItem("shardx-patchlog-seen-version", scenario.seen);
      if (scenario.unread) w.localStorage.setItem("shardx-patchlog-unread-count", scenario.unread);
      w.eval(bundle.outputFiles[0].text);
      const unmount = w.mountGate();
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(w.localStorage.getItem("shardx-patchlog-unread-count"), null);
      assert.ok(w.badges.every(call => call.kind !== "attention" && call.value === undefined), "release notes never re-add a native count or attention");
      if (scenario.native) {
        const kind = scenario.platform === "Win32" ? "overlay" : "count";
        assert.ok(w.badges.some(call => call.kind === kind && call.value === undefined), "native tile receives an explicit clear");
      } else {
        assert.equal(w.badges.length, 0);
      }
      if (!scenario.failVersion) assert.equal(w.localStorage.getItem("shardx-patchlog-seen-version"), "2.1.61");
      unmount();
      assert.equal(w.localStorage.getItem("shardx-patchlog-unread-count"), null, "cleanup cannot recreate the alert");
    } finally {
      dom.window.close();
    }
  });
}
