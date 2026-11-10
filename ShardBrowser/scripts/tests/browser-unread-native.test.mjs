import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
function run(binary, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', data => output += data);
    child.stderr.on('data', data => output += data);
    child.on('error', reject);
    child.on('exit', (code, signal) => code === 0 ? resolve(output) : reject(new Error(`${binary}: ${code ?? signal}\n${output}`)));
  });
}
test('two native browser processes independently flash, retain and clear Dock badges', {
  skip: process.platform !== 'darwin', timeout: 30000,
}, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shardx-native-test-'));
  try {
    const library = path.join(dir, 'BrowserUnread.dylib');
    const app = path.join(dir, 'browser-test.app', 'Contents');
    mkdirSync(path.join(app, 'MacOS'), { recursive: true });
    mkdirSync(path.join(app, 'Resources'), { recursive: true });
    writeFileSync(path.join(app, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>browser-test</string><key>CFBundleIconFile</key><string>app.icns</string><key>CFBundleIdentifier</key><string>com.niuniu.browser-icon-test</string></dict></plist>');
    copyFileSync(path.join(root, 'src-tauri/resources/browser-icons/icon.icns'), path.join(app, 'Resources/app.icns'));
    const binary = path.join(app, 'MacOS', 'browser-test');
    const flags = ['-fobjc-arc', '-Wall', '-Werror', '-framework', 'AppKit', '-framework', 'Foundation'];
    const source = process.env.SHARDX_NATIVE_SOURCE || path.join(root, 'src-tauri/resources/ShardXDockBadge.m');
    execFileSync('clang', ['-dynamiclib', ...flags, source, '-o', library]);
    execFileSync('codesign', ['--force', '--sign', '-', library], { stdio: 'pipe' });
    execFileSync('clang', [...flags, path.join(root, 'scripts/tests/browser-unread-macos.m'), '-o', binary]);
    const output = await Promise.all([3, 8].map(async count => {
      const state = path.join(dir, `${count}.state`);
      writeFileSync(state, '0 0\n');
      const args = [state, String(count)];
      if (count === 3) args.push(`--shardx-dock-icon=${path.join(dir, `${count}-dock.png`)}`);
      const result = await run(binary, args, {
        ...process.env, SHARDX_BROWSER_UNREAD_STATE: state, DYLD_INSERT_LIBRARIES: library,
      });
      assert.match(result, new RegExp(`count=${count} attention=1 flashed=1 cleared=1 icon=1`));
      assert.match(readFileSync(`${state}.status`, 'utf8'), /count=0 generation=1/);
      return result.trim();
    }));
    console.log(output.join('\n'));
    const browser = process.env.SHARDX_TEST_BROWSER;
    if (browser) {
      assert.ok(existsSync(browser), 'explicit test browser must exist');
      const state = path.join(dir, 'chromium.state');
      writeFileSync(state, '11 1\n');
      const child = spawn(browser, [`--user-data-dir=${path.join(dir, 'profile')}`, '--no-first-run',
        '--no-default-browser-check', '--disable-background-networking', 'about:blank'], {
        env: { ...process.env, SHARDX_BROWSER_UNREAD_STATE: state, DYLD_INSERT_LIBRARIES: library },
        stdio: 'ignore',
      });
      const closed = new Promise(resolve => child.once('exit', resolve));
      let spawnError;
      child.once('error', error => { spawnError = error; });
      try {
        let status = '';
        for (let i = 0; i < 80; i++) {
          await new Promise(resolve => setTimeout(resolve, 100));
          if (spawnError) throw spawnError;
          if (existsSync(`${state}.status`)) { status = readFileSync(`${state}.status`, 'utf8'); break; }
          assert.equal(child.exitCode, null, 'browser exited before acknowledging native module');
        }
        assert.equal(status, `pid=${child.pid} count=11 generation=1\n`);
        console.log(`real Chromium acknowledged native unread: ${status.trim()}`);
      } finally {
        if (child.exitCode === null && !spawnError) {
          child.kill('SIGTERM');
          const forced = setTimeout(() => child.kill('SIGKILL'), 3000);
          await closed;
          clearTimeout(forced);
        }
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
