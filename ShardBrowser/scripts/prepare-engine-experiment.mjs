import { access, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyPinnedTree, hashFile, inventoryTree, isWithin, PINNED_ENGINE, validateDescriptor } from "./lib/native-host-probe.mjs";

export function parseExperimentArgs(args) {
  if (args.length === 1 && args[0] === "--help") return { help: true };
  const result = { build: PINNED_ENGINE.build };
  const names = new Map([
    ["--engine", "engine"], ["--runtime-manifest", "manifest"], ["--output", "output"],
    ["--platform", "platform"], ["--build", "build"],
  ]);
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (!names.has(flag) || seen.has(flag)) throw new Error(`Unknown or duplicate argument: ${flag}`);
    seen.add(flag);
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
    result[names.get(flag)] = value;
  }
  if (!result.engine || !result.manifest || !result.output || !["macos", "windows"].includes(result.platform)) {
    throw new Error("Required: --engine APP_OR_DIRECTORY --runtime-manifest JSON --output NEW_DIRECTORY --platform macos|windows");
  }
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(result.build)) throw new Error("Invalid experimental build identity");
  return result;
}

async function validateBundle(source, platform, version) {
  if (platform === "macos") {
    if (process.platform !== "darwin") throw new Error("Preparing a macOS bundle requires macOS plist tools");
    const result = spawnSync("plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-",
      path.join(source, "Contents/Info.plist")], { encoding: "utf8", timeout: 10000 });
    if (result.error || result.status !== 0 || result.stdout.trim() !== version) {
      throw new Error(`Bundle version does not match fixed Chromium ${version}`);
    }
  } else if (!(await readdir(source)).includes(`${version}.manifest`)) {
    throw new Error(`Windows bundle must contain its ${version}.manifest version marker`);
  }
  const executable = platform === "macos" ? "Contents/MacOS/ShardX" : "chrome.exe";
  const binary = path.join(source, executable);
  const info = await stat(binary);
  if (!info.isFile() || (platform === "macos" && !(info.mode & 0o111))) {
    throw new Error("Engine executable is missing or not executable");
  }
  return executable;
}

export async function prepareExperiment(options) {
  const source = await realpath(options.engine);
  const output = path.resolve(options.output);
  const destination = path.join(await realpath(path.dirname(output)), path.basename(output));
  if (isWithin(source, destination) || isWithin(destination, source)) {
    throw new Error("Experiment output and original engine must be disjoint");
  }
  try {
    await access(output);
    throw new Error("Experiment output already exists");
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const descriptorBytes = await readFile(options.manifest);
  const descriptor = validateDescriptor(JSON.parse(descriptorBytes), PINNED_ENGINE.version, options.build);
  const executable = await validateBundle(source, options.platform, descriptor.version);
  // Validate all symbolic links before creating an output directory.
  await inventoryTree(source);
  await mkdir(output);
  const report = {
    schemaVersion: 1, status: "preparing",
    platform: options.platform, arch: options.platform === "macos" ? "aarch64" : "x86_64",
    engineVersion: descriptor.version, engineBuild: descriptor.build,
    source, output, originalUnchanged: false, copyUnchanged: false,
    nativeHostingAvailable: false, supplierMaterials: "not-supplied",
  };
  try {
    await mkdir(path.join(output, "engine"));
    const engineName = path.basename(source);
    const copied = await copyPinnedTree(source, path.join(output, "engine", engineName));
    await validateBundle(copied.copy, options.platform, descriptor.version);
    report.originalUnchanged = JSON.stringify(await inventoryTree(source)) === JSON.stringify(copied.entries);
    report.copyUnchanged = JSON.stringify(await inventoryTree(copied.copy)) === JSON.stringify(copied.entries);
    if (!report.originalUnchanged || !report.copyUnchanged) throw new Error("Engine changed while preparing the experiment");
    const portableFiles = Object.fromEntries(Object.entries(copied.entries).map(([name, entry]) => [
      name.split(path.sep).join("/"),
      entry.type === "symlink" ? { ...entry, target: entry.target.split(path.sep).join("/") } : entry,
    ]));
    report.binarySha256 = await hashFile(path.join(copied.copy, executable));
    const lock = {
      schemaVersion: 1, platform: report.platform, arch: report.arch,
      chromiumVersion: descriptor.version, engineBuild: descriptor.build,
      engineRoot: `engine/${engineName}`, executable, files: portableFiles,
    };
    const request = {
      schemaVersion: 1, status: "awaiting-supplier-not-sent",
      fixedChromiumBase: PINNED_ENGINE.version, baselineBuild: PINNED_ENGINE.build,
      observedBuild: descriptor.build, requestedPlatforms: ["macos-arm64", "windows-x64"],
      originalBinarySha256: report.binarySha256,
      requiredDeliverables: [
        "matching native-hosting SDK or buildable engine source with all fingerprint patches",
        "distinct experimental build identity, source revision, toolchain and reproducible build instructions",
        "versioned ABI and threading, transport, ownership and failure documentation",
        "runnable two-profile, cross-process native-host example with no independent browser top-levels",
      ],
      requiredOperations: [
        "create", "attach", "detach", "activate", "focus", "resize-dpi",
        "input-ime-clipboard", "destroy", "crash-notification",
        "tab-popup-permission-download-extension-ownership",
      ],
      acceptance: {
        hostMainWindows: 1, isolatedProfileProcesses: 2, consecutiveViewSwitches: 100,
        retainPageDraftAndScroll: true, preserveProxyFingerprintAndStorageIsolation: true,
        hiddenTopLevelsAccepted: false, canvasAccepted: false, ordinaryWebViewAccepted: false,
      },
    };
    await writeFile(path.join(output, "SOURCE-MANIFEST.json"), descriptorBytes, { flag: "wx" });
    await writeFile(path.join(output, "SUPPLIER-REQUEST.json"), `${JSON.stringify(request, null, 2)}\n`, { flag: "wx" });
    // Publish the lock last: partial preparation never yields a usable lock.
    await writeFile(path.join(output, "ENGINE-LOCK.json"), `${JSON.stringify(lock, null, 2)}\n`, { flag: "wx" });
    report.status = "pinned-awaiting-supplier";
    report.lock = path.join(output, "ENGINE-LOCK.json");
    await writeFile(path.join(output, "REPORT.json"), `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
    return report;
  } catch (error) {
    report.status = "error";
    report.error = error.message;
    await writeFile(path.join(output, "REPORT.json"), `${JSON.stringify(report, null, 2)}\n`);
    throw error;
  }
}

async function main() {
  const options = parseExperimentArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`Prepare immutable inputs, not native-hosting acceptance (exit 0 = preparation only).
node scripts/prepare-engine-experiment.mjs --engine APP_OR_DIRECTORY --runtime-manifest JSON
  --platform macos|windows --output NEW_DIRECTORY [--build ${PINNED_ENGINE.build}]
Fixed Chromium base: ${PINNED_ENGINE.version}. A derived build requires an explicit matching --build.
Set NIUNIU_ENGINE_LOCK to the resulting absolute ENGINE-LOCK.json path for launcher experiments.
The supplier request is generated locally; this tool does not send it or execute a supplier SDK.`);
    return;
  }
  console.log(JSON.stringify(await prepareExperiment(options)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: "error", reason: error.message }));
    process.exitCode = 1;
  });
}
