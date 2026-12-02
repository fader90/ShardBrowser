import { cp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { inventoryTree } from "./lib/native-host-probe.mjs";

const sorted = value => JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));

export async function bundleNativeEngine(lockFile, resources) {
  const originalLock = await realpath(lockFile);
  const lock = JSON.parse(await readFile(originalLock, "utf8"));
  const source = await realpath(path.resolve(path.dirname(originalLock), lock.engineRoot));
  const lockDirectory = path.dirname(originalLock);
  if (!source.startsWith(lockDirectory + path.sep)) throw new Error("Engine escapes lock directory");
  if (sorted(await inventoryTree(source)) !== sorted(lock.files)) throw new Error("Engine file lock mismatch");
  const destination = path.join(resources, "native-engine");
  if (destination.startsWith(source + path.sep) || source.startsWith(destination + path.sep))
    throw new Error("Engine source and bundle must be disjoint");
  await mkdir(destination);
  // Keep a real bundle boundary. Without the .app suffix Chromium's helper
  // sandbox resolves the launcher's outer bundle and denies the browser's
  // MachPortRendezvousServer, leaving every renderer disconnected.
  const engineRoot = lock.platform === "windows" ? "engine" : "engine.app";
  await cp(source, path.join(destination, engineRoot), {
    recursive: true, dereference: false, verbatimSymlinks: true, errorOnExist: true, force: false,
  });
  if (sorted(await inventoryTree(path.join(destination, engineRoot))) !== sorted(lock.files))
    throw new Error("Bundled engine differs from locked input");
  await writeFile(path.join(destination, "ENGINE-LOCK.json"), JSON.stringify({ ...lock, engineRoot }, null, 2) + "\n");
  await writeFile(path.join(resources, "native-host-preview.json"),
    JSON.stringify({ engineLock: "native-engine/ENGINE-LOCK.json", enableNativeHost: true }, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw new Error("Expected ENGINE-LOCK.json and bundle Resources directory");
  await bundleNativeEngine(process.argv[2], process.argv[3]);
}
