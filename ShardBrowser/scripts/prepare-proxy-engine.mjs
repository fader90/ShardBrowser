import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const version = "1.14.3";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const destination = path.join(root, "src-tauri", "resources", "sing-box");
const platform = process.env.NIUNIU_PROXY_ENGINE_PLATFORM || (process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : process.platform);
const executableName = platform === "windows" ? "sing-box.exe" : "sing-box";
const arch = process.env.NIUNIU_PROXY_ENGINE_ARCH || (process.arch === "x64" ? "amd64" : process.arch === "arm64" ? "arm64" : "");
const extension = platform === "windows" ? "zip" : "tar.gz";
const assetName = `sing-box-${version}-${platform}-${arch}${platform === "linux" && arch === "amd64" ? "-glibc" : ""}.${extension}`;
const marker = path.join(destination, ".version");
const checksums = {
  'sing-box-1.14.3-darwin-arm64.tar.gz': '0360ce634a04c26a6b4fd957517987bb4f6c8950f63435ce3c5af2fcae5860c5',
  'sing-box-1.14.3-windows-amd64.zip': 'd8b86ef58936dba9230ec6a57ffa4243933f3c14ef4809828b6c553440ed1518',
  'sing-box-1.14.3-linux-amd64-glibc.tar.gz': 'cadbaded70a635d0c37bf52614d8e3116542243247211e0b441328595c62acb6',
};
const platformMarker = `${version}/${platform}/${arch}`;

if (!["darwin", "windows", "linux"].includes(platform) || !arch) throw new Error(`Unsupported sing-box platform: ${platform}/${arch}`);
try {
  if ((await readFile(marker, "utf8")).trim() === platformMarker && (await readdir(destination)).includes(executableName)) {
    console.log(`Using bundled sing-box ${version} (${platform}/${arch}).`);
    process.exit(0);
  }
} catch {}

const temp = await mkdtemp(path.join(tmpdir(), "niuniu-sing-box-"));
try {
  const archivePath = path.join(temp, `sing-box.${extension}`);
  const assetUrl = `https://github.com/SagerNet/sing-box/releases/download/v${version}/${assetName}`;
  if (!checksums[assetName]) throw new Error(`No pinned SHA-256 for ${assetName}`);
  const response = await fetch(assetUrl, { redirect: "follow" });
  if (!response.ok) throw new Error(`Could not download sing-box ${version}: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== checksums[assetName]) throw new Error(`sing-box download checksum mismatch: ${assetName}`);
  await writeFile(archivePath, archive);
  const extracted = path.join(temp, "extracted");
  await mkdir(extracted);
  if (platform === "windows") {
    if (process.platform === "win32") {
      const quote = value => `'${value.replaceAll("'", "''")}'`;
      execFileSync("powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath ${quote(archivePath)} -DestinationPath ${quote(extracted)} -Force`], { stdio: "inherit" });
    } else {
      execFileSync("unzip", ["-q", archivePath, "-d", extracted], { stdio: "inherit" });
    }
  } else execFileSync("tar", ["-xzf", archivePath, "-C", extracted], { stdio: "inherit" });

  async function findFile(directory, name) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isFile() && entry.name === name) return entryPath;
      if (entry.isDirectory()) {
        const found = await findFile(entryPath, name);
        if (found) return found;
      }
    }
    return null;
  }
  const binary = await findFile(extracted, executableName);
  if (!binary) throw new Error(`sing-box archive did not contain ${executableName}`);
  const licenseResponse = await fetch(`https://raw.githubusercontent.com/SagerNet/sing-box/v${version}/LICENSE`);
  if (!licenseResponse.ok) throw new Error(`Could not fetch sing-box license: HTTP ${licenseResponse.status}`);
  const license = Buffer.from(await licenseResponse.arrayBuffer());
  const staging = `${destination}.next`;
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  await copyFile(binary, path.join(staging, executableName));
  if (platform !== "windows") await chmod(path.join(staging, executableName), 0o755);
  await writeFile(path.join(staging, "COPYING"), license);
  await writeFile(path.join(staging, ".version"), platformMarker);
  await rm(destination, { recursive: true, force: true });
  await (await import("node:fs/promises")).rename(staging, destination);
  console.log(`Prepared sing-box ${version} (${platform}/${arch}).`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
