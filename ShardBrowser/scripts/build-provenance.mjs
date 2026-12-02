import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const [binary, output] = process.argv.slice(2);
if (!binary || !output) throw new Error('Usage: node scripts/build-provenance.mjs BINARY OUTPUT');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const readJson = async name => JSON.parse(await readFile(name, 'utf8'));
const normalizedHash = bytes => {
  try { return hash(Buffer.from(new TextDecoder('utf-8', { fatal: true }).decode(bytes).replaceAll('\r\n', '\n'))); }
  catch { return hash(bytes); }
};
async function files(directory, prefix = '', normalize = false) {
  const result = {};
  for (const entry of (await readdir(path.join(directory, prefix), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(result, await files(directory, relative, normalize));
    else if (entry.isFile()) result[relative] = (normalize ? normalizedHash : hash)(await readFile(path.join(directory, relative)));
  }
  return result;
}
const extension = 'src-tauri/browser-extension/shardx-web-assistant';
const manifest = await readJson(`${extension}/manifest.json`);
for (const [name, constant] of [['background.js', 'BACKGROUND_VERSION'], ['content.js', 'ASSISTANT_VERSION']]) {
  const source = await readFile(`${extension}/${name}`, 'utf8');
  const version = source.match(new RegExp(`${constant}\\s*=\\s*"([^"]+)"`))?.[1];
  if (version !== manifest.version) throw new Error(`${name} version mismatch`);
}
const sourcePaths = ['src', 'src-tauri/src', extension, 'src-tauri/browser-extension/shardx-notification-bridge', 'src-tauri/resources/ShardXDockBadge.m', 'src-tauri/resources/BrowserUnread.c', 'src-tauri/resources/browser-icons', 'src-tauri/build.rs', 'src-tauri/license-config.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'package.json', 'package-lock.json'];
const sourceNames = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...sourcePaths], { encoding: 'utf8' }).split('\0').filter(Boolean);
const sourceStatus = execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', ...sourcePaths], { encoding: 'utf8' });
const vcRuntimeDir = process.env.NIUNIU_VC_RUNTIME_DIR;
const vcRuntimeFiles = {};
if (process.platform === 'win32') {
  if (!vcRuntimeDir) throw new Error('NIUNIU_VC_RUNTIME_DIR is required for Windows builds');
  for (const entry of (await readdir(vcRuntimeDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isFile() && /\.(?:dll|manifest)$/i.test(entry.name)) {
      vcRuntimeFiles[entry.name] = hash(await readFile(path.join(vcRuntimeDir, entry.name)));
    }
  }
  if (!Object.hasOwn(vcRuntimeFiles, 'msvcp140.dll') || !Object.hasOwn(vcRuntimeFiles, 'vcruntime140.dll')) {
    throw new Error('The selected Visual C++ runtime does not include msvcp140.dll / vcruntime140.dll');
  }
}
const sourceFiles = {};
const normalizedSourceFiles = {};
const deletedSourceFiles = [];
for (const name of sourceNames) {
  try {
    const bytes = await readFile(name);
    sourceFiles[name] = hash(bytes);
    normalizedSourceFiles[name] = normalizedHash(bytes);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    deletedSourceFiles.push(name);
  }
}
const provenance = {
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  source_worktree_dirty: sourceStatus.length > 0,
  app_version: (await readJson('package.json')).version,
  extension_version: manifest.version,
  target: process.env.NIUNIU_BUILD_TARGET || (process.platform === 'win32' ? 'x86_64-pc-windows-msvc' : process.platform === 'darwin' ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin` : `${process.arch}-linux`),
  binary: { name: path.basename(binary), sha256: hash(await readFile(binary)) },
  source_files: sourceFiles,
  source_files_lf: normalizedSourceFiles,
  deleted_source_files: deletedSourceFiles.sort(),
  extension_files: await files(extension),
  extension_files_lf: await files(extension, '', true),
  frontend_files: await files('dist'),
  proxy_engine_files: await files('src-tauri/resources/sing-box'),
  vc_runtime_files: vcRuntimeFiles,
};
await writeFile(output, JSON.stringify(provenance, null, 2) + '\n');
console.log(`Recorded build provenance: desktop ${provenance.app_version}, extension ${manifest.version}, commit ${provenance.commit}`);
