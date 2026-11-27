import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { snapshotBuildInputs, changedBuildInputs } from "../lib/build-inputs.mjs";

test("packaging detects modified, added and removed source without treating staged resources as source", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "shardx-build-inputs-"));
  try {
    execFileSync("git", ["init", "-q", root]);
    await mkdir(path.join(root, "generated"));
    await writeFile(path.join(root, "generated", "resource"), "initial");
    await writeFile(path.join(root, "source.ts"), "initial");
    await writeFile(path.join(root, "deleted.ts"), "initial");
    execFileSync("git", ["add", "."], { cwd: root });
    const before = await snapshotBuildInputs(root, ["generated"]);
    await writeFile(path.join(root, "generated", "resource"), "packaged variant");
    assert.deepEqual(changedBuildInputs(before, await snapshotBuildInputs(root, ["generated"])), []);
    await writeFile(path.join(root, "source.ts"), "changed");
    await writeFile(path.join(root, "new.ts"), "new");
    await rm(path.join(root, "deleted.ts"));
    assert.deepEqual(changedBuildInputs(before, await snapshotBuildInputs(root, ["generated"])),
      ["deleted.ts", "new.ts", "source.ts"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
