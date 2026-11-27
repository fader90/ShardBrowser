import { readFile, writeFile, mkdir, mkdtemp, cp, rm, realpath, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { inspectExtension } from "./lib/extension-variant.mjs";
import { configureBuildCache } from "./shared-build-cache.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const options = new Map();
for (let index = 0; index < args.length; index++) {
  const flag = args[index];
  if (!["--variant", "--platform", "--extension-source", "--check", "--build"].includes(flag)) {
    throw new Error(`Unknown argument: ${flag}`);
  }
  if (options.has(flag)) throw new Error(`Duplicate argument: ${flag}`);
  if (flag === "--check" || flag === "--build") options.set(flag, true);
  else {
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
    options.set(flag, value);
  }
}
if (options.has("--check") === options.has("--build")) throw new Error("Choose exactly one action: --check or --build");
const variant = options.get("--variant");
const platform = options.get("--platform");
if (!["lan-10", "lan-192"].includes(variant) || !["macos", "windows"].includes(platform) || !options.get("--extension-source")) {
  throw new Error("Required: --variant lan-10|lan-192 --platform macos|windows --extension-source DIRECTORY --check|--build");
}
const source = await realpath(path.resolve(options.get("--extension-source")));
const destination = path.join(root, "src-tauri/browser-extension/shardx-web-assistant");
const destinationReal = await realpath(destination);
if (source === destinationReal || source.startsWith(`${destinationReal}${path.sep}`)) {
  throw new Error("Choose an independent extension input directory");
}
// All input validation precedes any package output or resource changes.
const extension = await inspectExtension(source, variant);
const config = JSON.parse(await readFile(path.join(root, "src-tauri/tauri.conf.json"), "utf8"));
if (config.identifier !== "com.niuniu.launcher.singlewindow") throw new Error("Preview packaging requires the isolated application identifier");
const git = (...values) => execFileSync("git", values, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const digest = (value) => createHash("sha256").update(value).digest("hex");
const sourceNames = git("ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
const sourceFiles = {};
for (const name of sourceNames.sort()) {
  try { sourceFiles[name] = digest(await readFile(path.join(root, name))); }
  catch (error) { if (error.code !== "ENOENT" && error.code !== "EISDIR") throw error; }
}
const record = {
  status: "validated-inputs",
  commit: git("rev-parse", "HEAD").trim(),
  dirty_patch_sha256: digest(git("diff", "--binary", "HEAD")),
  source_files: sourceFiles,
  application: { identifier: config.identifier, productName: config.productName, version: config.version },
  platform, extension,
  acceptance: { native_single_window: "pending-engine-host", remote_services: "not-contacted", imported_extension_storage: "pending-identity-validation" },
};
if (options.has("--check")) {
  console.log(JSON.stringify({ status: record.status, application: record.application, platform, variant, extension_version: extension.extension_version, runtime_files: Object.keys(extension.files).length }));
} else {
  const buildCache = await configureBuildCache({ root,
    source: process.env.SHARDX_BUILD_CACHE_SOURCE,
    targetOverride: process.env.CARGO_TARGET_DIR, apply: true });
  record.build_cache = buildCache;
  const output = path.resolve(root, "../artifacts/preview", variant, platform, new Date().toISOString().replace(/[:.]/g, "-"));
  const backup = await mkdtemp(path.join(tmpdir(), "niuniu-preview-package-"));
  const resources = [destination, path.join(root, "src-tauri/resources/sing-box")];
  const existed = [];
  try {
    for (const [index, directory] of resources.entries()) {
      try { await access(directory); await cp(directory, path.join(backup, String(index)), { recursive: true }); existed[index] = true; }
      catch (error) { if (error.code !== "ENOENT") throw error; existed[index] = false; }
    }
    await mkdir(output, { recursive: true });
    const environment = {
      ...process.env,
      CARGO_TARGET_DIR: buildCache.sharedTarget || buildCache.target,
      SHARDX_EXTENSION_SOURCE: source, NIUNIU_DEPLOYMENT_VARIANT: variant,
      SHARDX_PACKAGE_PREFIX: `niuniu-single-window-preview-${variant}`,
      SHARDX_MACOS_OUTPUT_DIR: output, SHARDX_WINDOWS_OUTPUT_DIR: output,
      NIUNIU_PROXY_ENGINE_PLATFORM: platform === "macos" ? "darwin" : "windows",
      NIUNIU_PROXY_ENGINE_ARCH: platform === "macos" ? "arm64" : "amd64",
    };
    await writeFile(path.join(output, "PREVIEW-INPUTS.json"), `${JSON.stringify(record, null, 2)}\n`);
    const build = spawnSync("bash", [platform === "macos" ? "scripts/package-macos-dmg.sh" : "scripts/package-windows-macos.sh"], { cwd: root, env: environment, stdio: "inherit" });
    if (build.error) throw build.error;
    if (build.status !== 0) throw new Error(`Preview build exited with status ${build.status}`);
    const after = await inspectExtension(source, variant);
    if (JSON.stringify(after.files) !== JSON.stringify(extension.files)) throw new Error("Extension input changed during build");
    const bundled = await inspectExtension(destination, variant);
    if (JSON.stringify(bundled.files) !== JSON.stringify(extension.files)) throw new Error("Bundled extension differs from verified input");
    record.status = "built-not-platform-accepted";
    await writeFile(path.join(output, "PREVIEW-INPUTS.json"), `${JSON.stringify(record, null, 2)}\n`);
    console.log(`Preview package: ${output}`);
  } finally {
    for (const [index, directory] of resources.entries()) {
      // Only resources inside this preview checkout are restored.
      if (existed[index] !== undefined) {
        await rm(directory, { recursive: true, force: true });
        if (existed[index]) await cp(path.join(backup, String(index)), directory, { recursive: true });
      }
    }
    await rm(backup, { recursive: true, force: true });
  }
}
