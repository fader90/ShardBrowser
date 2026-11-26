import { cp, lstat, readFile, readdir, readlink, realpath } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

export const PINNED_ENGINE = Object.freeze({ version: "158.0.8127.36", build: "4" });

export function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** Relative internal links are preserved; no link in a delivered copy may point at live data. */
export async function inventoryTree(directory) {
  const root = await realpath(directory);
  const entries = {};
  async function visit(relative) {
    const current = path.join(root, relative);
    const info = await lstat(current);
    if (info.isSymbolicLink()) {
      const target = await readlink(current);
      if (path.isAbsolute(target) || !isWithin(root, await realpath(current))) {
        throw new Error(`External or absolute symbolic link: ${relative}`);
      }
      entries[relative] = { type: "symlink", target };
    } else if (info.isDirectory()) {
      for (const name of (await readdir(current)).sort()) await visit(path.join(relative, name));
    } else if (info.isFile()) {
      entries[relative] = { type: "file", size: info.size, sha256: await hashFile(current) };
    } else {
      throw new Error(`Unsupported file type: ${relative}`);
    }
  }
  await visit("");
  return entries;
}

export async function copyPinnedTree(source, destination) {
  const sourceRoot = await realpath(source);
  // The caller creates a fresh experiment directory, never an existing runtime.
  const destinationParent = await realpath(path.dirname(destination));
  const destinationRoot = path.join(destinationParent, path.basename(destination));
  if (isWithin(sourceRoot, destinationRoot) || isWithin(destinationRoot, sourceRoot)) {
    throw new Error("Experiment and source directories must be disjoint");
  }
  try {
    await lstat(destinationRoot);
    throw new Error("Engine copy destination already exists");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const before = await inventoryTree(sourceRoot);
  await cp(sourceRoot, destinationRoot, {
    recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true,
  });
  const copied = await inventoryTree(destinationRoot);
  if (JSON.stringify(before) !== JSON.stringify(copied)) throw new Error("Copied engine tree differs from the pinned source");
  return { source: sourceRoot, copy: destinationRoot, entries: before };
}

export function validateDescriptor(descriptor, version = PINNED_ENGINE.version, build = PINNED_ENGINE.build) {
  if (descriptor.installed_chromium_version !== version || String(descriptor.installed_engine_build) !== build) {
    throw new Error(`Engine pin mismatch: expected ${version} / build ${build}`);
  }
  return { version, build, archive_etag: descriptor.browser_etag ?? null };
}

export function parseProbeArgs(args) {
  const result = { mode: "inspect", durationMs: 6000, ...PINNED_ENGINE };
  const names = new Map([
    ["--mode", "mode"], ["--engine", "engine"], ["--runtime-manifest", "manifest"],
    ["--output", "output"], ["--extension-source", "extension"], ["--variant", "variant"],
    ["--duration-ms", "durationMs"],
  ]);
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--help" && args.length === 1) return { help: true };
    if (!names.has(flag) || seen.has(flag)) throw new Error(`Unknown or duplicate argument: ${flag}`);
    seen.add(flag);
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
    result[names.get(flag)] = value;
  }
  if (!["inspect", "observe", "compile-windows"].includes(result.mode)) throw new Error("Choose inspect, observe or compile-windows");
  if (!result.output) throw new Error("--output must name a new experiment directory");
  result.durationMs = Number(result.durationMs);
  if (!Number.isInteger(result.durationMs) || result.durationMs < 2000 || result.durationMs > 30000) {
    throw new Error("--duration-ms must be an integer between 2000 and 30000");
  }
  if (result.mode !== "compile-windows" && (!result.engine || !result.manifest || !result.extension || !["lan-10", "lan-192"].includes(result.variant))) {
    throw new Error("Required: --engine APP_OR_DIRECTORY --runtime-manifest JSON --extension-source DIRECTORY --variant lan-10|lan-192");
  }
  return result;
}

export function assessNativeHosting(observation) {
  const snapshots = observation.inventory ?? [];
  const browserPids = new Set((observation.profiles ?? []).map(profile => profile.pid));
  const browserWindows = snapshots.filter(window => browserPids.has(window.pid) && window.topLevel && window.visible);
  const hostWindows = snapshots.filter(window => window.pid === observation.hostPid && window.topLevel && window.visible);
  // Observation is intentionally incapable of certifying an unimplemented attach operation.
  return {
    status: "blocked",
    reason: "native-hosting-interface-unverified",
    attach: "not-executed-no-verified-interface",
    visibleBrowserTopLevels: browserWindows.length,
    visibleHostTopLevels: hostWindows.length,
    singleWindow: browserWindows.length > 0 ? "failed-independent-top-levels" : "not-proven",
    cycles100: "not-run-attach-prerequisite-missing",
    fingerprintIsolation: "not-tested",
    productionReady: false,
  };
}

export function assessSyntheticStorage(proofs) {
  const byProfile = new Map();
  for (const proof of proofs) {
    if (!["A", "B"].includes(proof.profile)) continue;
    if (!byProfile.has(proof.profile)) byProfile.set(proof.profile, proof);
  }
  return ["A", "B"].every(profile => {
    const proof = byProfile.get(profile);
    return proof?.beforeStorage === null && proof.beforeCookie === ""
      && proof.storage === profile && proof.cookie === `native_probe=${profile}`;
  }) ? "passed-fresh-same-origin-contexts" : "not-proven";
}

/** This proves continuity across window activation, never across an unimplemented native attach. */
export function assessPageContinuity(proofs) {
  return ["A", "B"].every(profile => {
    const samples = proofs.filter(proof => proof.profile === profile);
    const first = samples[0], last = samples.at(-1);
    return samples.length >= 2 && typeof first.session === "string" && first.session.length > 0
      && last.session === first.session && last.draft === first.draft && last.scrollY === first.scrollY
      && last.storage === profile && last.cookie === `native_probe=${profile}`;
  }) ? "passed-window-activation-only" : "not-proven";
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}
