import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, realpath, symlink, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { configureBuildCache, parseCacheArgs } from "../shared-build-cache.mjs";

const marker = "Signature: 8a477f597d28d172789f06886806bc55";
async function fixture(run) {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "shardx-build-cache-")));
  const root = path.join(directory, "preview/ShardBrowser");
  const source = path.join(directory, "ShardX/ShardBrowser");
  for (const project of [root, source]) {
    await mkdir(path.join(project, "src-tauri"), { recursive: true });
    await writeFile(path.join(project, "package.json"), '{"name":"niuniu-launcher"}');
    await writeFile(path.join(project, "src-tauri/Cargo.toml"), '[package]\nname = "niuniu"');
    await writeFile(path.join(project, "src-tauri/Cargo.lock"), "same-dependencies");
  }
  try { await run({ directory, root, source, target: path.join(root, "src-tauri/target"),
    shared: path.join(source, "src-tauri/target") }); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test("cache arguments reject unknown, duplicate and missing values", () => {
  assert.deepEqual(parseCacheArgs(["--ensure", "--source", "/source", "--print-target"]),
    { apply: true, source: "/source", printTarget: true });
  assert.throws(() => parseCacheArgs(["--source"]), /Missing/);
  assert.throws(() => parseCacheArgs(["--ensure", "--ensure"]), /duplicate/);
  assert.throws(() => parseCacheArgs(["--remove"]), /Unknown/);
});

test("dry run is read-only; default source is the sibling original project", () => fixture(async ({ root, target, shared }) => {
  const report = await configureBuildCache({ root });
  assert.equal(report.mode, "shared-pending");
  assert.equal(report.lockfilesMatch, true);
  assert.equal(report.sharedTarget, shared);
  await assert.rejects(lstat(target), { code: "ENOENT" });
  await assert.rejects(lstat(shared), { code: "ENOENT" });
}));

test("shared cache writes reach the original and repeated setup is idempotent", () => fixture(async ({ root, target, shared }) => {
  assert.equal((await configureBuildCache({ root, apply: true })).changed, true);
  assert.equal(await realpath(target), await realpath(shared));
  await writeFile(path.join(target, "test-artifact"), "compiled");
  assert.equal(await readFile(path.join(shared, "test-artifact"), "utf8"), "compiled");
  assert.equal((await configureBuildCache({ root, apply: true })).changed, false);
}));

test("concurrent first-time build entry points retain the same shared cache link", () => fixture(async ({ root, target, shared }) => {
  const reports = await Promise.all(Array.from({ length: 6 }, () => configureBuildCache({ root, apply: true })));
  assert.equal(await realpath(target), await realpath(shared));
  assert.ok(reports.every(report => report.mode === "shared"));
  assert.equal(reports.filter(report => report.changed).length, 1);
}));

test("local cache is never overwritten; explicit migration preserves every file", () => fixture(async ({ directory, root, target }) => {
  await mkdir(target);
  await writeFile(path.join(target, "CACHEDIR.TAG"), marker);
  await writeFile(path.join(target, "keep"), "old-build");
  await assert.rejects(configureBuildCache({ root, apply: true }), /preserved/);
  const backup = path.join(directory, "old-cache");
  await configureBuildCache({ root, apply: true, backup });
  assert.equal(await readFile(path.join(backup, "keep"), "utf8"), "old-build");
  assert.equal((await lstat(target)).isSymbolicLink(), true);
}));

test("bad marker and existing or overlapping backup reject before mutation", () => fixture(async ({ directory, root, source, target }) => {
  await mkdir(target);
  await writeFile(path.join(target, "CACHEDIR.TAG"), "not-cargo");
  await assert.rejects(configureBuildCache({ root, apply: true, backup: path.join(directory, "old") }), /marker/);
  await writeFile(path.join(target, "CACHEDIR.TAG"), marker);
  for (const backup of [root, source, path.join(source, "backup"), path.join(target, "backup"), directory]) {
    await assert.rejects(configureBuildCache({ root, apply: true, backup }), /overlap|exists/);
    assert.equal((await lstat(target)).isDirectory(), true);
  }
}));

test("foreign links and non-directory target are rejected without changing the original", () => fixture(async ({ directory, root, target, shared }) => {
  await mkdir(shared);
  const foreign = path.join(directory, "foreign");
  await mkdir(foreign);
  await symlink(foreign, target, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(configureBuildCache({ root, apply: true }), /different cache/);
  assert.equal(await realpath(target), await realpath(foreign));
  await rm(target);
  await writeFile(target, "not-a-directory");
  await assert.rejects(configureBuildCache({ root, apply: true }), /not a cache directory/);
  assert.equal(await readFile(target, "utf8"), "not-a-directory");
}));

test("source aliases into preview and external targets reject", () => fixture(async ({ directory, root, source, target, shared }) => {
  await assert.rejects(configureBuildCache({ root, source: root, apply: true }), /disjoint/);
  await symlink(path.join(root, "src-tauri"), shared, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(configureBuildCache({ root, source, apply: true }), /overlaps/);
  await rm(shared);
  await symlink(directory, shared, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(configureBuildCache({ root, source, apply: true }), /overlap|outside/);
  await assert.rejects(lstat(target), { code: "ENOENT" });
}));

test("standalone checkouts stay local; missing explicit source fails closed", () => fixture(async ({ root, source, target }) => {
  await rm(source, { recursive: true });
  assert.equal((await configureBuildCache({ root, apply: true })).mode, "local");
  await assert.rejects(configureBuildCache({ root, source, apply: true }), /not found/);
  await assert.rejects(lstat(target), { code: "ENOENT" });
}));

test("building this branch inside the original checkout keeps its own cache", () => fixture(async ({ source, shared }) => {
  const report = await configureBuildCache({ root: source, apply: true });
  assert.equal(report.mode, "local");
  assert.equal(report.target, shared);
  await assert.rejects(lstat(shared), { code: "ENOENT" });
}));

test("explicit Cargo target overrides discovery and does not mutate either project", () => fixture(async ({ root, source, target, shared }) => {
  const report = await configureBuildCache({ root, source: "/missing", targetOverride: "../explicit", apply: true });
  assert.equal(report.mode, "explicit-target");
  assert.equal(report.target, path.resolve(root, "../explicit"));
  await assert.rejects(lstat(target), { code: "ENOENT" });
  await assert.rejects(lstat(shared), { code: "ENOENT" });
  await writeFile(path.join(source, "src-tauri/Cargo.lock"), "different-dependencies");
  assert.equal((await configureBuildCache({ root })).lockfilesMatch, false);
}));

test("missing shared source never silently replaces a dangling cache link", () => fixture(async ({ root, source, target }) => {
  await configureBuildCache({ root, apply: true });
  await rm(source, { recursive: true });
  await assert.rejects(configureBuildCache({ root, apply: true }), /source is missing/);
  assert.equal((await lstat(target)).isSymbolicLink(), true);
}));
