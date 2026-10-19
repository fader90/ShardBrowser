import { homedir } from 'node:os';
import path from 'node:path';
import { readdir, readFile, rm } from 'node:fs/promises';

export async function findIncompletePackages(registrySources) {
  const broken = [];
  for (const registry of await readdir(registrySources, { withFileTypes: true })) {
    if (!registry.isDirectory()) continue;
    const root = path.join(registrySources, registry.name);
    for (const packageEntry of await readdir(root, { withFileTypes: true })) {
      if (!packageEntry.isDirectory()) continue;
      const directory = path.join(root, packageEntry.name);
      let manifest;
      try { manifest = await readFile(path.join(directory, 'Cargo.toml'), 'utf8'); }
      catch { continue; }
      const header = /^\[lib\][ \t]*\r?$/m.exec(manifest);
      if (!header) continue;
      const bodyStart = header.index + header[0].length;
      const tail = manifest.slice(bodyStart);
      const nextSection = /^\[[^\]]+\][ \t]*\r?$/m.exec(tail);
      const body = nextSection ? tail.slice(0, nextSection.index) : tail;
      const declared = body.match(/^\s*path\s*=\s*["']([^"']+)["']/m)?.[1] || 'src/lib.rs';
      try { await readFile(path.join(directory, declared)); }
      catch { broken.push({ directory, manifest: path.join(directory, 'Cargo.toml'), missing: declared }); }
    }
  }
  return broken;
}

if (process.env.GITHUB_ACTIONS === 'true' && process.platform === 'win32') {
  const cargoHome = process.env.CARGO_HOME || path.join(homedir(), '.cargo');
  const sources = path.join(cargoHome, 'registry', 'src');
  const broken = await findIncompletePackages(sources).catch(error => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  });
  for (const item of broken) {
    console.warn(`Removing incomplete Cargo cache package ${path.basename(item.directory)}: missing ${item.missing}`);
    await rm(item.directory, { recursive: true, force: true });
  }
  console.log(`Cargo registry repair: ${broken.length} incomplete package(s) removed.`);
} else {
  console.log('Cargo registry repair is restricted to Windows GitHub Actions runners.');
}
