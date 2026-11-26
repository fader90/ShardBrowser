import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

const { JSDOM } = createRequire(import.meta.url)("jsdom");
const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost/" });
for (const key of ["window", "document", "HTMLElement", "Event", "localStorage"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.__TAURI_INTERNALS__ = {};
const directory = await mkdtemp(fileURLToPath(new URL(".license-status-", import.meta.url)));
test.after(() => rm(directory, { recursive: true, force: true }));
const result = await build({
  stdin: {
    contents: "export { LicenseStatus } from './widgets/LicenseStatus/LicenseStatus'; export { LicenseCard } from './widgets/LicenseCard/LicenseCard'; export { useLang } from './shared/i18n';",
    resolveDir: fileURLToPath(new URL("../../src/", import.meta.url)), loader: "tsx",
  },
  bundle: true, write: false, format: "esm", platform: "node", packages: "external", jsx: "automatic",
  plugins: [{
    name: "license-status-ipc-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^@proxyshard\/shardx-ui-kit$/ }, () => ({ path: fileURLToPath(import.meta.resolve("@proxyshard/shardx-ui-kit")) }));
      builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "ipc", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const invoke = (...args) => globalThis.__licenseInvoke(...args);", loader: "js" }));
    },
  }],
});
const modulePath = join(directory, "license.mjs");
await writeFile(modulePath, result.outputFiles[0].text);
const { LicenseStatus, LicenseCard, useLang } = await import(pathToFileURL(modulePath).href);
useLang.getState().setLang("en");
const host = document.getElementById("root");
const base = {
  can_launch: false, device_id: "fixture-device", server_url: "http://127.0.0.1:8999",
  expires_at: null, last_verified_at: 1795680000, last_error: null,
  upstream_proxy_enabled: false, upstream_proxy_count: 0,
};

test("permanent expiry requires a verified active license in both visible status surfaces", async () => {
  for (const [state, canLaunch, verified, permanent] of [
    ["unactivated", false, null, false], ["invalid", false, null, false],
    ["revoked", false, base.last_verified_at, false], ["offline_expired", false, base.last_verified_at, false],
    ["clock_error", false, base.last_verified_at, false], ["active", true, base.last_verified_at, true],
    ["active", false, base.last_verified_at, false], ["active", true, null, false],
  ]) {
    const status = { ...base, state, can_launch: canLaunch, last_verified_at: verified };
    globalThis.__licenseInvoke = async (command) => {
      if (command === "license_status") return status;
      if (command === "license_ping") return;
      throw new Error(`Unexpected IPC: ${command}`);
    };
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(React.Fragment, null,
      React.createElement(LicenseStatus),
      React.createElement(LicenseCard),
    )));
    try {
      assert.equal(host.textContent.includes("Permanent"), permanent, `${state}, can_launch=${canLaunch}, verified=${verified}`);
    } finally {
      await act(async () => root.unmount());
    }
  }
});

test("finite expiry remains visible for expired licenses", async () => {
  const expiresAt = 1795600000;
  globalThis.__licenseInvoke = async (command) => command === "license_status" ? { ...base, state: "expired", expires_at: expiresAt } : undefined;
  const root = createRoot(host);
  await act(async () => root.render(React.createElement(React.Fragment, null,
    React.createElement(LicenseStatus),
    React.createElement(LicenseCard),
  )));
  assert.ok(host.textContent.includes(new Date(expiresAt * 1000).toLocaleDateString()));
  assert.ok(host.textContent.includes(new Date(expiresAt * 1000).toLocaleString("en-US")));
  assert.ok(!host.textContent.includes("Permanent"));
  await act(async () => root.unmount());
});

test("a late license check cannot overwrite a newer license change in the shared shell", async () => {
  const pending = [];
  globalThis.__licenseInvoke = (command) => {
    if (command === "license_status") return new Promise((resolve) => pending.push(resolve));
    if (command === "license_ping") return Promise.resolve();
    throw new Error(`Unexpected IPC: ${command}`);
  };
  const root = createRoot(host);
  await act(async () => root.render(React.createElement(LicenseStatus)));
  await act(async () => window.dispatchEvent(new Event("license-changed")));
  assert.equal(pending.length, 2);
  await act(async () => pending[1]({ ...base, state: "revoked" }));
  const current = host.textContent;
  await act(async () => pending[0]({ ...base, state: "active", can_launch: true }));
  assert.equal(host.textContent, current);
  assert.ok(!host.textContent.includes("Permanent"));
  await act(async () => root.unmount());
});
