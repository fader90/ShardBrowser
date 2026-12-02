import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const result = await build({
  entryPoints: [new URL("../../src/pages/workspace/model.ts", import.meta.url).pathname],
  bundle: true, write: false, platform: "node", format: "esm",
});
const { parseWorkspaceLayout, defaultWorkspaceLayout, createRequestGate } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
);

test("layout restoration rejects account data, invalid fields and out-of-range widths", () => {
  const restored = parseWorkspaceLayout({
    accounts: false, inspector: "false", accountWidth: 10000, inspectorWidth: -1,
    profileId: "not-layout", token: "not-layout", focus: true, footer: null,
  });
  assert.equal(restored.accounts, false);
  assert.equal(restored.inspector, defaultWorkspaceLayout.inspector);
  assert.equal(restored.accountWidth, 420);
  assert.equal(restored.inspectorWidth, 240);
  assert.equal(restored.footer, false);
  assert.deepEqual(Object.keys(restored), Object.keys(defaultWorkspaceLayout));
  assert.deepEqual(parseWorkspaceLayout(null), defaultWorkspaceLayout);
  assert.equal(parseWorkspaceLayout({ accountWidth: NaN }).accountWidth, 252);
});

test("new workspaces reserve width for websites and still restore an explicitly opened inspector", () => {
  assert.equal(parseWorkspaceLayout(null).inspector, false);
  assert.equal(parseWorkspaceLayout({ inspector: true }).inspector, true);
});

test("a response for a previous account is rejected after switching or unmounting", () => {
  const gate = createRequestGate();
  const accountA = gate.begin();
  const accountB = gate.begin();
  assert.equal(gate.current(accountA), false);
  assert.equal(gate.current(accountB), true);
  gate.cancel();
  assert.equal(gate.current(accountB), false);
});

 test("default workspace shows management navigation only and reset preserves account access", () => {
  assert.deepEqual(defaultWorkspaceLayout, { accounts: true, inspector: false, header: false,
    footer: false, navigation: true, accountWidth: 252, inspectorWidth: 300 });
  assert.equal(parseWorkspaceLayout({ header: true, footer: true }).header, true);
  assert.equal(parseWorkspaceLayout({ header: true, footer: true }).footer, true);
});
