import { lstat, mkdir, readFile, realpath, rename, symlink, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const inside = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
};
async function statOrMissing(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// Only the target directory is shared. Sources, dist, engine bundles and profile
// data remain in their respective checkouts. Cargo serializes target writers.
export async function configureBuildCache({
  root = projectRoot, source, apply = false, backup, targetOverride,
} = {}) {
  root = await realpath(root);
  if (targetOverride) {
    const target = path.resolve(root, targetOverride);
    return { mode: "explicit-target", target, changed: false };
  }
  const explicitSource = Boolean(source);
  source = path.resolve(root, source || "../../ShardX/ShardBrowser");
  const target = path.join(root, "src-tauri/target");
  if (!(await statOrMissing(source))) {
    if (explicitSource) throw new Error(`Source project not found: ${source}`);
    // Standalone checkouts and CI retain the normal local Cargo directory.
    if ((await statOrMissing(target))?.isSymbolicLink()) {
      throw new Error(`Shared target exists but its source is missing: ${target}`);
    }
    return { mode: "local", target, changed: false };
  }
  source = await realpath(source);
  // The same branch may later be built in the original ShardX checkout.
  if (!explicitSource && source === root) return { mode: "local", target, changed: false };
  if (inside(root, source) || inside(source, root)) {
    throw new Error("Source and preview projects must be disjoint");
  }
  for (const directory of [root, source]) {
    const manifest = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
    if (!["niuniu-launcher", "niu-moumou"].includes(manifest.name)) throw new Error(`Unexpected source project: ${directory}`);
    await readFile(path.join(directory, "src-tauri/Cargo.toml"));
  }
  const sourceTarget = path.join(source, "src-tauri/target");
  const sourceState = await statOrMissing(sourceTarget);
  let sharedTarget = sourceTarget;
  if (sourceState) {
    sharedTarget = await realpath(sourceTarget);
    if (!(await lstat(sharedTarget)).isDirectory()) throw new Error("Shared target must be a directory");
    // Never follow a source-project alias back into this checkout.
    if (inside(root, sharedTarget) || inside(sharedTarget, root)) {
      throw new Error("Shared target overlaps the preview project");
    }
    if (sourceState.isSymbolicLink() && !inside(source, sharedTarget)) {
      throw new Error("Source target links outside the source project; use CARGO_TARGET_DIR explicitly");
    }
  }
  const current = await statOrMissing(target);
  const lockfilesMatch = (await readFile(path.join(root, "src-tauri/Cargo.lock"), "utf8")) ===
    (await readFile(path.join(source, "src-tauri/Cargo.lock"), "utf8"));
  const report = { mode: "shared", target, sharedTarget, source, lockfilesMatch, changed: false };
  if (current?.isSymbolicLink()) {
    if (await realpath(target) !== sharedTarget) throw new Error(`Target already links to a different cache: ${target}`);
    return report;
  }
  if (current && !current.isDirectory()) throw new Error(`Target is not a cache directory: ${target}`);
  if (current) {
    if (!backup) throw new Error("Existing local target preserved; migrate once with --backup NEW_DIRECTORY");
    // Require Cargo's cache marker before moving an existing directory.
    const tag = await readFile(path.join(target, "CACHEDIR.TAG"), "utf8");
    if (!tag.includes("Signature: 8a477f597d28d172789f06886806bc55")) {
      throw new Error("Existing target has no valid Cargo cache marker");
    }
    backup = path.resolve(root, backup);
    const backupParent = await realpath(path.dirname(backup));
    backup = path.join(backupParent, path.basename(backup));
    if (inside(target, backup) || inside(backup, target) ||
        inside(source, backup) || inside(backup, source) ||
        inside(backup, root)) {
      throw new Error("Backup overlaps a protected source or target");
    }
    if (await statOrMissing(backup)) throw new Error(`Backup already exists: ${backup}`);
    report.backup = backup;
  }
  if (!apply) return { ...report, mode: "shared-pending" };
  if (!sourceState) await mkdir(sharedTarget, { recursive: true });
  let moved = false;
  let linked = false;
  try {
    if (current) { await rename(target, backup); moved = true; }
    try {
      await symlink(sharedTarget, target, process.platform === "win32" ? "junction" : "dir");
      linked = true;
    } catch (error) {
      // Two build entry points can initialize the same empty checkout together.
      // An already-correct link belongs to the other caller and must survive.
      if (error.code !== "EEXIST" || await realpath(target) !== sharedTarget) throw error;
    }
    if (await realpath(target) !== sharedTarget) throw new Error("Shared cache link verification failed");
  } catch (error) {
    // A failed setup restores the original directory; it never deletes a cache.
    if (linked && (await statOrMissing(target))?.isSymbolicLink() &&
        await realpath(target) === sharedTarget) await unlink(target);
    if (moved) await rename(backup, target);
    throw error;
  }
  return { ...report, changed: moved || linked };
}

export function parseCacheArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    const field = { "--source": "source", "--backup": "backup", "--ensure": "apply",
      "--print-target": "printTarget", "--help": "help" }[flag];
    if (!field || field in options) throw new Error(`Unknown or duplicate argument: ${flag}`);
    if (["source", "backup"].includes(field)) {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error(`Missing value: ${flag}`);
      options[field] = value;
    } else options[field] = true;
  }
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseCacheArgs(process.argv.slice(2));
    if (options.help) {
      console.log("node scripts/shared-build-cache.mjs [--source SHARDBROWSER_DIRECTORY] [--ensure] [--backup NEW_DIRECTORY] [--print-target]");
    } else {
      const report = await configureBuildCache({ ...options, source: options.source || process.env.SHARDX_BUILD_CACHE_SOURCE,
        targetOverride: process.env.CARGO_TARGET_DIR });
      console.log(options.printTarget ? report.sharedTarget || report.target : JSON.stringify(report));
    }
  } catch (error) {
    console.error(`Build cache: ${error.message}`);
    process.exitCode = 1;
  }
}
