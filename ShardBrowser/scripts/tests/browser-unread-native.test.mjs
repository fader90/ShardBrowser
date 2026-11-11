import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
test('Windows unread numbers use a single artwork path and clear shell overlays', () => {
  const source = readFileSync(process.env.SHARDX_WINDOWS_UNREAD_SOURCE
    || path.join(root, 'src-tauri/resources/BrowserUnread.c'), 'utf8');
  const overlayCalls = [...source.matchAll(/ITaskbarList3_SetOverlayIcon\s*\(([^;]+)\)/g)];
  assert.ok(overlayCalls.length > 0, 'stale shell overlays must be cleared');
  for (const [, args] of overlayCalls) {
    assert.equal(args.split(',')[2].trim(), 'NULL',
      'the shell overlay must not draw a second number over numbered window artwork');
  }
  assert.match(source, /DrawIconEx\(dc, width - badge_size, 0, badge,/);
  assert.match(source, /WM_SETICON, ICON_BIG, \(LPARAM\)large/);
  assert.match(source, /WM_SETICON, ICON_SMALL, \(LPARAM\)small/);
  assert.match(source, /elapsed >= 1500 \|\| \(elapsed \/ 250\) % 2 == 0/);
  assert.match(source, /FLASHW_ALL \| FLASHW_TIMERNOFG/);
  assert.match(source, /if \(unread_count == 0\) FlashWindowEx\(&flash\)/);
});

test('Windows badge renders at target size in the upper right without rescaling a fixed bitmap', () => {
  const source = readFileSync(process.env.SHARDX_WINDOWS_UNREAD_SOURCE
    || path.join(root, 'src-tauri/resources/BrowserUnread.c'), 'utf8');
  assert.match(source, /DrawIconEx\(dc, width - badge_size, 0, badge,/,
    'unread badge must stay inside the upper-right corner');
  assert.match(source, /badge_icon\(count, badge_size\)/,
    'render each badge for its actual destination size');
  assert.match(source, /static void resample_badge\(/);
  assert.doesNotMatch(source, /data\[y \* 32 \+ x\] \|= 0xff000000/,
    'do not force translucent edge pixels opaque');
});

test('Windows badge resampling preserves smooth premultiplied alpha at taskbar and DPI sizes', {
  skip: process.platform === 'win32',
}, () => {
  const source = readFileSync(process.env.SHARDX_WINDOWS_UNREAD_SOURCE
    || path.join(root, 'src-tauri/resources/BrowserUnread.c'), 'utf8');
  const start = source.indexOf('static void resample_badge(');
  const end = source.indexOf('static HICON badge_icon(', start);
  assert.ok(start >= 0 && end > start);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shardx-badge-pixels-'));
  try {
    const program = path.join(dir, 'pixels.c');
    const binary = path.join(dir, 'pixels');
    writeFileSync(program, `#include <assert.h>
#include <stdlib.h>
#include <stdio.h>
${source.slice(start, end)}
int main(void) {
  int sizes[] = {9, 12, 14, 19, 24, 28, 38, 57, 76, 153, 307};
  for (unsigned int n = 0; n < sizeof(sizes) / sizeof(sizes[0]); n++) {
    int size = sizes[n], raster = size * 4;
    unsigned int *samples = malloc((size_t)raster * raster * sizeof(*samples));
    unsigned int *pixels = malloc(((size_t)size * size + 2) * sizeof(*pixels));
    assert(samples && pixels);
    for (int i = 0; i < raster * raster; i++) samples[i] = 0x00d92d20;
    pixels[0] = pixels[size * size + 1] = 0x12345678;
    resample_badge(samples, pixels + 1, size);
    assert(pixels[0] == 0x12345678 && pixels[size * size + 1] == 0x12345678);
    unsigned int *out = pixels + 1;
    assert(out[(size / 2) * size + size / 2] == 0xffd92d20);
    assert(out[0] == 0 && out[size - 1] == 0);
    int fractional = 0;
    for (int y = 0; y < size; y++) for (int x = 0; x < size; x++) {
      unsigned int p = out[y * size + x], alpha = p >> 24;
      assert(((p >> 16) & 255) <= alpha && ((p >> 8) & 255) <= alpha && (p & 255) <= alpha);
      assert(p == out[y * size + size - 1 - x]);
      assert(p == out[(size - 1 - y) * size + x]);
      if (alpha > 0 && alpha < 255) fractional++;
    }
    assert(fractional > 0);
    for (int i = 0; i < raster * raster; i++) samples[i] = 0x00ffffff;
    resample_badge(samples, out, size);
    assert(out[(size / 2) * size + size / 2] == 0xffffffff);
    free(samples); free(pixels);
  }
  puts("PASS: 11 badge sizes, smooth alpha, symmetry, white glyph samples, bounds");
}
`);
    execFileSync('clang', ['-std=c11', '-O1', '-Wall', '-Wextra', '-Werror',
      '-fsanitize=address,undefined', program, '-o', binary]);
    const output = execFileSync(binary, { encoding: 'utf8' });
    assert.match(output, /PASS: 11 badge sizes/);
    console.log(output.trim());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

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


test('Windows native 20-window reminder host compiles; optional desktop integration', {
  skip: process.platform !== 'win32' && !process.env.SHARDX_MINGW_CC,
  timeout: 30000,
}, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shardx-windows-test-'));
  try {
    const source = path.join(root, 'scripts/tests/browser-unread-windows.c');
    const binary = path.join(dir, 'windows-reminder-test.exe');
    if (process.env.SHARDX_MINGW_CC) {
      execFileSync(process.env.SHARDX_MINGW_CC, ['-municode', '-O2', '-Wall', '-Wextra', '-Werror',
        source, '-o', binary, '-luser32', '-lgdi32', '-lole32', '-luuid', '-lshell32']);
    } else {
      execFileSync('cl', ['/nologo', '/W4', '/O2', source, `/Fo${path.join(dir, 'host.obj')}`,
        `/Fe${binary}`, '/link', 'user32.lib', 'gdi32.lib', 'ole32.lib', 'uuid.lib', 'shell32.lib']);
    }
    assert.equal(readFileSync(binary).subarray(0, 2).toString(), 'MZ');
    if (process.platform === 'win32' && process.env.SHARDX_WINDOWS_NATIVE_TEST === '1') {
      const output = await run(binary, [path.join(root, 'src-tauri/resources/browser-icons/icon.ico')], process.env);
      assert.match(output, /PASS: Windows 20 HWNDs, 10 minimized, foreground icon pulse/);
      console.log(output.trim());
    } else {
      console.log('Windows host compiled; interactive Windows desktop execution pending');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
