import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { transform } from "esbuild";

const source = await readFile(new URL("../../src/entities/profile/lib/selection.ts", import.meta.url), "utf8");
const { code } = await transform(source, { loader: "ts", format: "esm" });
const helper = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);

test("removed profile ids are pruned while surviving selections remain", () => {
  const selected = new Set(["removed-one", "kept", "removed-two"]);
  const next = helper.retainExistingProfileSelection(selected, ["kept", "new"]);

  assert.deepEqual([...next], ["kept"]);
  assert.deepEqual([...selected], ["removed-one", "kept", "removed-two"]);
});

test("empty profile list clears stale selection", () => {
  assert.deepEqual(
    [...helper.retainExistingProfileSelection(new Set(["deleted"]), [])],
    [],
  );
});
