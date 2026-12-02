import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolvePackageEngineLock } from "../lib/package-engine-input.mjs";
import { inventoryTree, PINNED_ENGINE } from "../lib/native-host-probe.mjs";

async function fixture(run) {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "niu-package-engine-")));
  const root = path.join(directory, "ShardBrowser");
  const input = path.join(directory, "artifacts/current/native-engine-input");
  const engine = path.join(input, "engine");
  await mkdir(root);
  await mkdir(engine, { recursive: true });
  await writeFile(path.join(engine, "binary"), "locked test engine");
  const lockFile = path.join(input, "ENGINE-LOCK.json");
  const lock = { schemaVersion: 1, platform: "macos", arch: "aarch64",
    chromiumVersion: PINNED_ENGINE.version, engineBuild: PINNED_ENGINE.build,
    engineRoot: "engine", executable: "binary", files: await inventoryTree(engine) };
  await writeFile(lockFile, JSON.stringify(lock));
  const resolve = options => resolvePackageEngineLock({ root, environmentLock: "", ...options });
  try { await run({ root, engine, lockFile, lock, resolve }); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test("macOS default engine is validated and recorded before packaging", () => fixture(async ({ resolve, lockFile }) => {
  assert.equal(await resolve({ platform: "macos" }), lockFile);
}));

test("macOS missing default engine stops input checking before a build", () => fixture(async ({ resolve, lockFile }) => {
  await rm(lockFile);
  await assert.rejects(resolve({ platform: "macos" }), { code: "ENOENT" });
}));

test("Windows keeps its installed runtime mode unless a lock is supplied", () => fixture(async ({ resolve }) => {
  assert.equal(await resolve({ platform: "windows" }), null);
}));

test("environment engine is validated and an explicit argument takes precedence", () => fixture(async ({ resolve, lockFile }) => {
  assert.equal(await resolve({ platform: "macos", environmentLock: lockFile }), lockFile);
  assert.equal(await resolve({ platform: "macos", lockFile, environmentLock: "/missing.json" }), lockFile);
  await assert.rejects(resolve({ platform: "windows", environmentLock: lockFile }), /platform/);
}));

test("wrong architecture, pin and changed engine bytes fail input checking", () => fixture(async ({ resolve, lockFile, lock, engine }) => {
  await writeFile(lockFile, JSON.stringify({ ...lock, arch: "x86_64" }));
  await assert.rejects(resolve({ platform: "macos" }), /architecture/);
  await writeFile(lockFile, JSON.stringify({ ...lock, engineBuild: "wrong" }));
  await assert.rejects(resolve({ platform: "macos" }), /version\/build/);
  await writeFile(lockFile, JSON.stringify(lock));
  await writeFile(path.join(engine, "binary"), "changed engine");
  await assert.rejects(resolve({ platform: "macos" }), /file lock mismatch/);
}));
