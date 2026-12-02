import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { inventoryTree } from "./lib/native-host-probe.mjs";

const acceptedEngineHash = "75ba13c6bc6e78d95878b29fab0d586a2a19ce29c155c369c82c50c6fe98ba29";
const sorted = value => JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));

export async function verifyMacosResources(directory) {
  const resources = await realpath(directory);
  const metadata = JSON.parse(await readFile(path.join(resources, "native-host-preview.json"), "utf8"));
  if (metadata.enableNativeHost !== true || metadata.engineLock !== "native-engine/ENGINE-LOCK.json")
    throw new Error("Single-window host metadata is missing or disabled");
  const lockPath = await realpath(path.join(resources, metadata.engineLock));
  if (!lockPath.startsWith(resources + path.sep)) throw new Error("Engine lock escapes resources");
  const lock = JSON.parse(await readFile(lockPath, "utf8"));
  if (lock.platform !== "macos" || lock.arch !== "aarch64" || lock.schemaVersion !== 1 ||
      lock.chromiumVersion !== "158.0.8127.36" || lock.engineBuild !== "4" || lock.engineRoot !== "engine.app" ||
      lock.executable !== "Contents/MacOS/ShardX" || lock.files?.[lock.executable]?.sha256 !== acceptedEngineHash)
    throw new Error("Release requires the validated macOS single-window engine");
  const engine = await realpath(path.join(path.dirname(lockPath), lock.engineRoot));
  if (!engine.startsWith(path.dirname(lockPath) + path.sep)) throw new Error("Engine escapes bundle");
  if (sorted(await inventoryTree(engine)) !== sorted(lock.files))
    throw new Error("Bundled engine inventory/hash mismatch");
  return { singleWindow: true, chromium: lock.chromiumVersion, build: lock.engineBuild, lockedFiles: Object.keys(lock.files).length };
}

export async function verifyMacosRelease(app, version) {
  const plist = path.join(app, "Contents/Info.plist");
  const field = name => execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${name}`, plist], { encoding: "utf8" }).trim();
  if (field("CFBundleDisplayName") !== "Niu-MōuMōu" || field("CFBundleShortVersionString") !== version ||
      field("CFBundleIdentifier") !== "com.niuniu.launcher.singlewindow")
    throw new Error("Release name, version or application identity mismatch");
  return { product: "Niu-MōuMōu", version, ...await verifyMacosResources(path.join(app, "Contents/Resources")) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw new Error("Expected APP_PATH VERSION");
  console.log(JSON.stringify(await verifyMacosRelease(process.argv[2], process.argv[3])));
}
