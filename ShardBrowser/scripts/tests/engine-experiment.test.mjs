import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, chmod, symlink, access, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseExperimentArgs, prepareExperiment } from "../prepare-engine-experiment.mjs";
import { inventoryTree } from "../lib/native-host-probe.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
async function fixture(body, build = "4") {
  const directory = await mkdtemp(path.join(tmpdir(), "niuniu-engine-intake-"));
  const engine = path.join(directory, "source");
  const manifest = path.join(directory, "manifest.json");
  await mkdir(engine);
  await writeFile(path.join(engine, "chrome.exe"), "synthetic fixture; never executed");
  await writeFile(path.join(engine, "158.0.8127.36.manifest"), "<assembly/>");
  await writeFile(manifest, JSON.stringify({ installed_chromium_version: "158.0.8127.36", installed_engine_build: build }));
  const options = { engine, manifest, platform: "windows", build, output: path.join(directory, "experiment") };
  try { await body(options, directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test("experiment arguments require an explicit platform and distinguish derivative builds", () => {
  assert.deepEqual(parseExperimentArgs(["--help"]), { help: true });
  assert.throws(() => parseExperimentArgs([]), /Required/);
  assert.throws(() => parseExperimentArgs(["--build", "4", "--build", "5"]), /duplicate/);
  assert.throws(() => parseExperimentArgs(["--unknown", "value"]), /Unknown/);
  const args = ["--engine", "/engine", "--runtime-manifest", "/manifest", "--output", "/new", "--platform", "macos"];
  assert.equal(parseExperimentArgs(args).build, "4");
  assert.equal(parseExperimentArgs([...args, "--build", "4-hosting-1"]).build, "4-hosting-1");
  assert.throws(() => parseExperimentArgs([...args, "--build", "../4"]), /identity/);
});

test("preparation copies every input, pins hashes and never claims SDK or native-host success", async () => fixture(async options => {
  const before = await inventoryTree(options.engine);
  const report = await prepareExperiment(options);
  assert.equal(report.status, "pinned-awaiting-supplier");
  assert.equal(report.nativeHostingAvailable, false);
  assert.equal(report.supplierMaterials, "not-supplied");
  assert.equal(report.originalUnchanged, true);
  assert.equal(report.copyUnchanged, true);
  const lock = JSON.parse(await readFile(report.lock, "utf8"));
  assert.equal(lock.engineBuild, "4");
  assert.equal(lock.chromiumVersion, "158.0.8127.36");
  assert.equal(lock.platform, "windows");
  assert.equal(lock.arch, "x86_64");
  const copy = path.join(options.output, lock.engineRoot);
  assert.deepEqual(await inventoryTree(copy), before);
  await writeFile(path.join(copy, "chrome.exe"), "changed isolated copy");
  assert.deepEqual(await inventoryTree(options.engine), before);
  assert.notDeepEqual(await inventoryTree(copy), lock.files);
  const request = JSON.parse(await readFile(path.join(options.output, "SUPPLIER-REQUEST.json"), "utf8"));
  assert.equal(request.status, "awaiting-supplier-not-sent");
  assert.ok(request.requiredOperations.includes("input-ime-clipboard"));
  assert.equal(request.acceptance.consecutiveViewSwitches, 100);
  assert.equal(request.acceptance.hiddenTopLevelsAccepted, false);
  assert.equal(request.originalBinarySha256, before["chrome.exe"].sha256);
}));

test("a derivative requires an explicit matching installed build and fixed base version", async () => fixture(async options => {
  const wrong = { ...options, build: "4" };
  await assert.rejects(prepareExperiment(wrong), /pin mismatch/);
  await assert.rejects(access(options.output), { code: "ENOENT" });
  assert.equal((await prepareExperiment(options)).engineBuild, "4-hosting-1");
}, "4-hosting-1"));

test("rejects mismatched bundle marker even when external descriptor claims the fixed version", async () => fixture(async options => {
  await rm(path.join(options.engine, "158.0.8127.36.manifest"));
  await assert.rejects(prepareExperiment(options), /version marker/);
  await assert.rejects(access(options.output), { code: "ENOENT" });
}));

test("rejects existing output, overlap and source aliases before modifying inputs", async () => fixture(async (options, directory) => {
  await mkdir(options.output);
  await writeFile(path.join(options.output, "keep"), "unrelated input");
  await assert.rejects(prepareExperiment(options), /already exists/);
  assert.equal(await readFile(path.join(options.output, "keep"), "utf8"), "unrelated input");
  await assert.rejects(prepareExperiment({ ...options, output: path.join(options.engine, "inside") }), /disjoint/);
  if (process.platform !== "win32") {
    const alias = path.join(directory, "alias");
    await symlink(options.engine, alias, "dir");
    await assert.rejects(prepareExperiment({ ...options, output: path.join(alias, "inside") }), /disjoint/);
  }
}));

test("rejects links into original data and preserves relative internal links", {
  skip: process.platform === "win32",
}, async () => fixture(async (options, directory) => {
  await writeFile(path.join(directory, "live"), "original data");
  await symlink("../live", path.join(options.engine, "bad-link"));
  await assert.rejects(prepareExperiment(options), /External or absolute/);
  await assert.rejects(access(options.output), { code: "ENOENT" });
  await rm(path.join(options.engine, "bad-link"));
  await symlink("chrome.exe", path.join(options.engine, "good-link"));
  const report = await prepareExperiment(options);
  const lock = JSON.parse(await readFile(report.lock, "utf8"));
  assert.deepEqual(lock.files["good-link"], { type: "symlink", target: "chrome.exe" });
}));

test("CLI errors are nonzero and do not create an experiment", async () => fixture(async options => {
  const child = spawnSync(process.execPath, [path.join(root, "scripts/prepare-engine-experiment.mjs"),
    "--engine", options.engine, "--runtime-manifest", options.manifest,
    "--output", options.output, "--platform", "windows", "--build", "wrong-build"],
  { encoding: "utf8" });
  assert.equal(child.status, 1);
  assert.match(JSON.parse(child.stderr).reason, /pin mismatch/);
  await assert.rejects(access(options.output), { code: "ENOENT" });
}));

test("macOS bundle version and executable permissions are inspected without running its code", {
  skip: process.platform !== "darwin",
}, async () => fixture(async (options, directory) => {
  const engine = path.join(directory, "test.app");
  await mkdir(path.join(engine, "Contents/MacOS"), { recursive: true });
  await writeFile(path.join(engine, "Contents/MacOS/ShardX"), "synthetic fixture; never executed");
  await chmod(path.join(engine, "Contents/MacOS/ShardX"), 0o755);
  await writeFile(path.join(engine, "Contents/Info.plist"),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>158.0.8127.36</string></dict></plist>');
  const report = await prepareExperiment({ ...options, engine, platform: "macos" });
  assert.equal(report.status, "pinned-awaiting-supplier");
  assert.equal(report.arch, "aarch64");
  const lock = JSON.parse(await readFile(report.lock, "utf8"));
  assert.equal(lock.executable, "Contents/MacOS/ShardX");
  await chmod(path.join(engine, "Contents/MacOS/ShardX"), 0o644);
  await assert.rejects(prepareExperiment({ ...options, engine, platform: "macos", output: path.join(directory, "bad") }), /not executable/);
}));
