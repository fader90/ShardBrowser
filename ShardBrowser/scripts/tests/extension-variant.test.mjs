import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectExtension, variants } from "../lib/extension-variant.mjs";

async function fixture(callback) {
  const directory = await mkdtemp(path.join(tmpdir(), "niuniu-variant-"));
  const routes = variants["local-9000"];
  try {
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify({
      manifest_version: 3, version: "1.2.3", host_permissions: [...routes.hosts],
    }));
    await writeFile(path.join(directory, "deployment-settings.js"),
      `globalThis.NIUNIU_DEPLOYMENT = Object.freeze(${JSON.stringify({ ...routes, token: "test-only-credential" })});\n`);
    await callback(directory);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("local 9000 deployment is recognized without exposing authentication", async () => fixture(async directory => {
  assert.deepEqual(Object.keys(variants), ["local-9000"]);
  const summary = await inspectExtension(directory, "local-9000");
  assert.equal(summary.variant, "local-9000");
  assert.equal(summary.defaults.aiUrl, "http://10.0.0.22:9000");
  assert.equal(summary.defaults.syncUrl, "http://10.0.0.22:9000");
  assert.equal(summary.files["manifest.json"].length, 64);
  assert.ok(!JSON.stringify(summary).includes("test-only-credential"));
}));

test("unrecognized deployments and mismatched service ports are rejected", async () => fixture(async directory => {
  await assert.rejects(inspectExtension(directory, "retired"), /explicit deployment/);
  const file = path.join(directory, "deployment-settings.js");
  await writeFile(file, (await readFile(file, "utf8")).replaceAll(":9000", ":8999"));
  await assert.rejects(inspectExtension(directory, "local-9000"), /does not match/);
}));

test("retired host permissions and executable settings are rejected", async () => fixture(async directory => {
  const file = path.join(directory, "manifest.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  manifest.host_permissions.push("http://192.168.1.1/*");
  await writeFile(file, JSON.stringify(manifest));
  await assert.rejects(inspectExtension(directory, "local-9000"), /mixes/);
  manifest.host_permissions = variants["local-9000"].hosts;
  await writeFile(file, JSON.stringify(manifest));
  await writeFile(path.join(directory, "deployment-settings.js"), "throw new Error('do not execute')");
  await assert.rejects(inspectExtension(directory, "local-9000"), /literal Object.freeze/);
  await writeFile(path.join(directory, "deployment-settings.js"),
    'globalThis.NIUNIU_DEPLOYMENT = Object.freeze({ translationUrl: (() => { globalThis.__executed = true; })() });');
  await assert.rejects(inspectExtension(directory, "local-9000"), /literal values/);
  assert.equal(globalThis.__executed, undefined);
}));

test("JavaScript literal defaults parse without changing bytes", async () => fixture(async directory => {
  const file = path.join(directory, "deployment-settings.js");
  const content = `// local deployment\n globalThis.NIUNIU_DEPLOYMENT = Object.freeze({
    translationUrl: "http://10.0.0.22:9000", aiUrl: 'http://10.0.0.22:9000',
    syncUrl: "http://10.0.0.22:9000", token: "test-only-credential",
  });`;
  await writeFile(file, content);
  assert.equal((await inspectExtension(directory, "local-9000")).variant, "local-9000");
  assert.equal(await readFile(file, "utf8"), content);
}));

test("bundled assistant is the local 1.8.13 runtime with desktop integration fixes", async () => {
  const source = new URL("../../../shardx-web-assistant-local/", import.meta.url);
  const bundled = new URL("../../src-tauri/browser-extension/shardx-web-assistant/", import.meta.url);
  const [expected, actual] = await Promise.all([
    inspectExtension(source.pathname, "local-9000"), inspectExtension(bundled.pathname, "local-9000"),
  ]);
  assert.equal(actual.extension_version, "1.8.13");
  assert.deepEqual(actual.files, expected.files);
  const manifest = JSON.parse(await readFile(new URL("manifest.json", bundled), "utf8"));
  for (const script of manifest.content_scripts) {
    for (const name of [...(script.js ?? []), ...(script.css ?? [])]) {
      assert.ok(actual.files[name], `Manifest asset is bundled: ${name}`);
    }
  }
  assert.ok(actual.files[manifest.background.service_worker]);
  assert.ok(manifest.content_scripts.some(script =>
    script.run_at === "document_start" && script.js?.includes("composer-send-guard.js")
      && script.js.indexOf("input-method-guard.js") >= 0
      && script.js.indexOf("input-method-guard.js") < script.js.indexOf("composer-send-guard.js")));
  for (const [name, constant] of [["background.js", "BACKGROUND_VERSION"], ["content.js", "ASSISTANT_VERSION"]]) {
    const code = await readFile(new URL(name, bundled), "utf8");
    assert.equal(code.match(new RegExp(`${constant}\\s*=\\s*"([^"]+)"`))?.[1], manifest.version);
  }
});
