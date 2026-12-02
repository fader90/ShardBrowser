import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { inventoryTree, PINNED_ENGINE } from "./native-host-probe.mjs";

export async function resolvePackageEngineLock({
  root, platform, lockFile, environmentLock = process.env.SHARDX_NATIVE_ENGINE_LOCK,
}) {
  const input = lockFile || environmentLock || (platform === "macos"
    ? path.resolve(root, "../artifacts/current/native-engine-input/ENGINE-LOCK.json") : null);
  if (!input) return null;
  const resolved = await realpath(input);
  const lock = JSON.parse(await readFile(resolved, "utf8"));
  if (lock.platform !== platform) throw new Error("Native engine platform does not match package platform");
  if (lock.schemaVersion !== 1 || lock.arch !== (platform === "macos" ? "aarch64" : "x86_64"))
    throw new Error("Native engine schema or architecture does not match package target");
  if (lock.chromiumVersion !== PINNED_ENGINE.version || lock.engineBuild !== PINNED_ENGINE.build)
    throw new Error("Native preview requires the verified engine version/build");
  const engine = await realpath(path.resolve(path.dirname(resolved), lock.engineRoot));
  if (!engine.startsWith(path.dirname(resolved) + path.sep))
    throw new Error("Engine must remain inside its isolated lock directory");
  const sorted = value => JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  if (sorted(await inventoryTree(engine)) !== sorted(lock.files)) throw new Error("Native engine file lock mismatch");
  return resolved;
}
