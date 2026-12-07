import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
const load = async file => {
  const result = await build({ entryPoints: [new URL(`../../src/${file}`, import.meta.url).pathname], bundle: true, write: false, format: "esm", platform: "node" });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
};
const { PROFILE_COLORS, randomDefault } = await load("entities/profile/model/randomDefaults.ts");
const { launchConcurrency, runProfileBatch } = await load("entities/profile/lib/batch.ts");
test("new accents use the full palette before repeating, including bag boundaries", () => {
  let previous = "";
  for (let round = 0; round < 4; round++) {
    const colors = Array.from({ length: PROFILE_COLORS.length }, () => randomDefault(PROFILE_COLORS, "unit-colors"));
    assert.equal(new Set(colors).size, PROFILE_COLORS.length);
    assert.notEqual(colors[0], previous);
    previous = colors.at(-1);
  }
});
test("fingerprint picks stay inside the supplied compatible library and do not repeat consecutively", () => {
  assert.equal(randomDefault([], "empty"), "");
  const library = ["real-mac-template-a", "real-mac-template-b", "real-mac-template-c"];
  const picks = Array.from({ length: 12 }, () => randomDefault(library, "unit-fingerprint"));
  picks.forEach((pick, index) => { assert(library.includes(pick)); if (index) assert.notEqual(pick, picks[index - 1]); });
  assert.equal(randomDefault(["only-compatible"], "unit-fingerprint"), "only-compatible");
});
test("4/8 GiB and weak/unknown CPUs serialize heavy launches, capable machines cap at two", async () => {
  for (const [cores, ram] of [[2, 4], [4, 12], [4, 16], [4, 32], [16, 8], [8, null], [NaN, 32]]) assert.equal(launchConcurrency(cores, ram), 1);
  assert.equal(launchConcurrency(8, 16), 2);
  assert.equal(launchConcurrency(64, 256), 2);
  let current = 0, peak = 0, completed = 0;
  const failures = await runProfileBatch(Array.from({ length: 10 }), launchConcurrency(2, 4), async () => {
    peak = Math.max(peak, ++current); await new Promise(resolve => setTimeout(resolve, 1)); completed++; current--;
  });
  assert.equal(peak, 1); assert.equal(completed, 10); assert.deepEqual(failures, []);
});
