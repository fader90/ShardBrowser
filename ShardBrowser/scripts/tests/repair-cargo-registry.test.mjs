import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findIncompletePackages } from '../repair-cargo-registry.mjs';

test('finds only registry crates with a declared missing library file', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cargo-registry-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = path.join(root, 'index.crates.io-example');
  const partial = path.join(registry, 'broken-1.0.0');
  const custom = path.join(registry, 'valid-custom-2.0.0');
  const noLibrary = path.join(registry, 'no-library-1.0.0');
  const alternateRegistry = path.join(root, 'other-index-hash');
  const rootPath = path.join(alternateRegistry, 'root-library-3.0.0');
  for (const directory of [partial, custom, noLibrary, rootPath]) await mkdir(directory, { recursive: true });
  await writeFile(path.join(partial, 'Cargo.toml'), '[lib]\nname="broken"\n');
  await writeFile(path.join(custom, 'Cargo.toml'), '[lib]\npath="lib.rs"\n');
  await writeFile(path.join(custom, 'lib.rs'), 'pub fn valid() {}');
  await writeFile(path.join(noLibrary, 'Cargo.toml'), '[package]\nname="no-library"\n');
  await writeFile(path.join(rootPath, 'Cargo.toml'), '[lib]\npath="lib.rs"\n');
  await writeFile(path.join(rootPath, 'lib.rs'), 'pub fn valid() {}');
  assert.deepEqual(await findIncompletePackages(root), [{ directory: partial, manifest: path.join(partial, 'Cargo.toml'), missing: 'src/lib.rs' }]);
});

test('supports manifests with a non-default library path', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cargo-registry-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'registry', 'crate-1.0.0');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'Cargo.toml'), '[lib]\npath="src/custom.rs"\n');
  const broken = await findIncompletePackages(root);
  assert.equal(broken[0].missing, 'src/custom.rs');
});
