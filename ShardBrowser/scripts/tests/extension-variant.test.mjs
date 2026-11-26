import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectExtension, variants } from "../lib/extension-variant.mjs";

async function fixture(variant, callback) {
  const directory = await mkdtemp(path.join(tmpdir(), "niuniu-variant-"));
  try {
    const routes = variants[variant];
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify({
      manifest_version: 3, version: "1.2.3", host_permissions: routes.hosts,
    }));
    await writeFile(path.join(directory, "deployment-settings.js"),
      `globalThis.NIUNIU_DEPLOYMENT = Object.freeze(${JSON.stringify({ ...routes, token: "test-only-credential" })});\n`);
    await callback(directory);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("both deployments are independently recognized without exposing authentication", async () => {
  for (const variant of Object.keys(variants)) {
    await fixture(variant, async (directory) => {
      const summary = await inspectExtension(directory, variant);
      assert.equal(summary.variant, variant);
      assert.equal(summary.defaults.aiUrl, variants[variant].aiUrl);
      assert.equal(summary.files["manifest.json"].length, 64);
      assert.ok(!JSON.stringify(summary).includes("test-only-credential"));
    });
  }
});

test("a differently labelled ZIP cannot select a different deployment", async () => {
  await fixture("lan-192", async (directory) => {
    await assert.rejects(inspectExtension(directory, "lan-10"), /does not match/);
    await assert.rejects(inspectExtension(directory, "latest"), /explicit deployment/);
  });
});

test("mixed host permissions and executable settings are rejected", async () => {
  await fixture("lan-10", async (directory) => {
    const file = path.join(directory, "manifest.json");
    const manifest = JSON.parse(await readFile(file, "utf8"));
    manifest.host_permissions.push(variants["lan-192"].hosts[0]);
    await writeFile(file, JSON.stringify(manifest));
    await assert.rejects(inspectExtension(directory, "lan-10"), /mixes/);
    manifest.host_permissions = variants["lan-10"].hosts;
    await writeFile(file, JSON.stringify(manifest));
    await writeFile(path.join(directory, "deployment-settings.js"), "throw new Error('do not execute')");
    await assert.rejects(inspectExtension(directory, "lan-10"), /literal Object.freeze/);
    await writeFile(path.join(directory, "deployment-settings.js"),
      'globalThis.NIUNIU_DEPLOYMENT = Object.freeze({ translationUrl: (() => { globalThis.__executed = true; })() });');
    await assert.rejects(inspectExtension(directory, "lan-10"), /literal values/);
    assert.equal(globalThis.__executed, undefined);
  });
});

test("formal JavaScript literal defaults with bare keys parse without changing bytes", async () => {
  await fixture("lan-10", async (directory) => {
    const file = path.join(directory, "deployment-settings.js");
    const content = `// formal deployment\n globalThis.NIUNIU_DEPLOYMENT = Object.freeze({
      translationUrl: "http://10.0.0.22:8999",
      aiUrl: 'http://10.0.0.22:8999',
      syncUrl: "https://browser.88honpay.com", token: "test-only-credential",
    });`;
    await writeFile(file, content);
    assert.equal((await inspectExtension(directory, "lan-10")).variant, "lan-10");
    assert.equal(await readFile(file, "utf8"), content);
  });
});
