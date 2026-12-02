import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { verifyMacosResources } from "../verify-macos-release.mjs";

test("release rejects a launcher without its single-window engine metadata", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "niu-release-"));
  try {
    await assert.rejects(verifyMacosResources(root), /ENOENT/);
    await writeFile(path.join(root, "native-host-preview.json"), JSON.stringify({
      enableNativeHost: false, engineLock: "native-engine/ENGINE-LOCK.json",
    }));
    await assert.rejects(verifyMacosResources(root), /missing or disabled/);
    await writeFile(path.join(root, "native-host-preview.json"), JSON.stringify({
      enableNativeHost: true, engineLock: "../ENGINE-LOCK.json",
    }));
    await assert.rejects(verifyMacosResources(root), /missing or disabled/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("release rejects an unvalidated engine and changed engine bytes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "niu-release-"));
  try {
    const native = path.join(root, "native-engine");
    await mkdir(path.join(native, "engine.app"), { recursive: true });
    await writeFile(path.join(root, "native-host-preview.json"), JSON.stringify({
      enableNativeHost: true, engineLock: "native-engine/ENGINE-LOCK.json",
    }));
    const lock = {
      platform: "macos", arch: "aarch64", schemaVersion: 1,
      chromiumVersion: "158.0.8127.36", engineBuild: "4", engineRoot: "engine.app",
      executable: "Contents/MacOS/ShardX",
      files: { "Contents/MacOS/ShardX": { type: "file", size: 49888, sha256: "invalid" } },
    };
    const lockFile = path.join(native, "ENGINE-LOCK.json");
    await writeFile(lockFile, JSON.stringify(lock));
    await assert.rejects(verifyMacosResources(root), /validated macOS/);
    lock.files[lock.executable].sha256 = "75ba13c6bc6e78d95878b29fab0d586a2a19ce29c155c369c82c50c6fe98ba29";
    await writeFile(lockFile, JSON.stringify(lock));
    await writeFile(path.join(native, "engine.app", "changed"), "unexpected file");
    await assert.rejects(verifyMacosResources(root), /inventory\/hash mismatch/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("release metadata agrees across npm, Tauri and Cargo while retaining profile identity", async () => {
  const root = new URL("../../", import.meta.url);
  const read = file => readFile(new URL(file, root), "utf8");
  const pkg = JSON.parse(await read("package.json"));
  const npmLock = JSON.parse(await read("package-lock.json"));
  const tauri = JSON.parse(await read("src-tauri/tauri.conf.json"));
  assert.equal(pkg.name, "niu-moumou");
  assert.equal(npmLock.name, pkg.name);
  assert.equal(npmLock.version, pkg.version);
  assert.equal(npmLock.packages[""].version, pkg.version);
  assert.equal(tauri.version, pkg.version);
  assert.equal(tauri.productName, "Niu-MōuMōu");
  assert.equal(tauri.identifier, "com.niuniu.launcher.singlewindow");
  assert.ok((await read("src-tauri/Cargo.toml")).includes(`version = "${pkg.version}"`));
  assert.ok((await read("src-tauri/Cargo.lock")).includes(`name = "niuniu"\nversion = "${pkg.version}"`));
});
