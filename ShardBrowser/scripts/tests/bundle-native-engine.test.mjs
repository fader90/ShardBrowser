import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { bundleNativeEngine } from "../bundle-native-engine.mjs";
import { inventoryTree } from "../lib/native-host-probe.mjs";

test("native preview carries an immutable, relocatable engine and preserves framework links", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "native-bundle-"));
  try {
    const input = path.join(root, "input"), engine = path.join(input, "engine");
    const resources = path.join(root, "Moved Preview.app/Contents/Resources");
    await mkdir(path.join(engine, "Versions/A"), { recursive: true });
    await mkdir(resources, { recursive: true });
    await writeFile(path.join(engine, "Versions/A/executable"), "pinned engine bytes");
    await symlink("Versions/A/executable", path.join(engine, "executable"));
    const files = await inventoryTree(engine);
    const lockFile = path.join(input, "ENGINE-LOCK.json");
    await writeFile(lockFile, JSON.stringify({ engineRoot: "engine", files }));
    await bundleNativeEngine(lockFile, resources);
    const metadata = JSON.parse(await readFile(path.join(resources, "native-host-preview.json"), "utf8"));
    assert.equal(path.isAbsolute(metadata.engineLock), false);
    const lock = JSON.parse(await readFile(path.join(resources, metadata.engineLock), "utf8"));
    assert.equal(lock.engineRoot, "engine.app", "Chromium must retain its own macOS bundle boundary");
    assert.deepEqual(await inventoryTree(path.join(resources, path.dirname(metadata.engineLock), lock.engineRoot)), files);
    await writeFile(path.join(resources, "native-engine", lock.engineRoot, "executable"), "changed copy");
    assert.equal(await readFile(path.join(engine, "executable"), "utf8"), "pinned engine bytes");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native bundle rejects changed input before creating the output", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "native-bundle-"));
  try {
    const engine = path.join(root, "engine");
    await mkdir(engine);
    await writeFile(path.join(engine, "binary"), "original");
    const lock = path.join(root, "lock.json");
    await writeFile(lock, JSON.stringify({ engineRoot: "engine", files: await inventoryTree(engine) }));
    await writeFile(path.join(engine, "binary"), "changed");
    await assert.rejects(bundleNativeEngine(lock, path.join(root, "output")), /file lock mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Windows engine remains relocatable beside the portable executable", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "windows-native-bundle-"));
  try {
    const engine = path.join(root, "input", "engine");
    const output = path.join(root, "portable");
    await mkdir(engine, { recursive: true });
    await mkdir(output);
    await writeFile(path.join(engine, "chrome.exe"), "locked Windows engine");
    const files = await inventoryTree(engine);
    const lockFile = path.join(root, "input", "ENGINE-LOCK.json");
    await writeFile(lockFile, JSON.stringify({ platform: "windows", engineRoot: "engine", executable: "chrome.exe", files }));
    await bundleNativeEngine(lockFile, output);
    const metadata = JSON.parse(await readFile(path.join(output, "native-host-preview.json"), "utf8"));
    const lock = JSON.parse(await readFile(path.join(output, metadata.engineLock), "utf8"));
    assert.equal(lock.engineRoot, "engine");
    assert.equal(lock.executable, "chrome.exe");
    assert.deepEqual(await inventoryTree(path.join(output, "native-engine", "engine")), files);
    assert.equal(await readFile(path.join(engine, "chrome.exe"), "utf8"), "locked Windows engine");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
