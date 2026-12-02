import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const result = await build({
  entryPoints: [new URL("../../src/pages/workspace/accountOrderModel.ts", import.meta.url).pathname],
  bundle: true, write: false, format: "esm", platform: "node",
});
const { parseAccountOrder, reconcileAccountOrder, mergeAccountOrder, orderedAccounts } =
  await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
const profiles = [
  { id: "c", created_at: "@300", pinned: false },
  { id: "b", created_at: "@200", pinned: false },
  { id: "a", created_at: "@100", pinned: false },
];
test("new profiles append even when the backend lists newest first", () => {
  assert.deepEqual(reconcileAccountOrder(profiles, []), ["a", "b", "c"]);
  const saved = ["c", "a", "b"];
  const next = [{ id: "d", created_at: "@400", pinned: false }, ...profiles];
  assert.deepEqual(reconcileAccountOrder(next, saved), [...saved, "d"]);
  assert.deepEqual(reconcileAccountOrder(next, JSON.parse(JSON.stringify(saved))), [...saved, "d"]);
});
test("filtered drops preserve hidden account positions and pin priority", () => {
  const saved = mergeAccountOrder(["a", "b", "c", "d"], ["c", "a"]);
  assert.deepEqual(saved, ["c", "b", "a", "d"]);
  const pinned = profiles.map(p => ({ ...p, pinned: p.id === "b" }));
  assert.deepEqual(orderedAccounts(pinned, saved).map(p => p.id), ["b", "c", "a"]);
  assert.deepEqual(profiles.map(p => p.id), ["c", "b", "a"], "input objects remain untouched");
});
test("invalid storage, deletion, and same-second creation are deterministic", () => {
  assert.deepEqual(parseAccountOrder({ a: 1 }), []);
  assert.deepEqual(parseAccountOrder(["a", "a", null, 12, "", "b"]), ["a", "b"]);
  assert.deepEqual(reconcileAccountOrder(profiles, ["missing", "b", "b"]), ["b", "a", "c"]);
  assert.deepEqual(reconcileAccountOrder([{ ...profiles[0], created_at: "@100" }, profiles[2]], []), ["a", "c"]);
});
