import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execute = promisify(execFile);
const project = fileURLToPath(new URL("../../", import.meta.url));

for (const fixture of [
  { file: "account-order-webkit.fixture.tsx", name: "account long-press ordering, append, reload, filtering and overflow", suffix: "-account-order" },
  { file: "browser-accounts-webkit.fixture.tsx", name: "management filters, account editor and real information lifecycle", suffix: "-accounts" },
  { file: "shortcut-reorder-webkit.fixture.tsx", name: "long-press website ordering, cancellation, keyboard and edge scrolling", suffix: "-reorder" },
  { file: "bottom-sites-scroll-webkit.fixture.tsx", name: "bottom command dock, persistent website manager and overflowing lists", suffix: "-scroll" },
  { file: "account-switcher-webkit.fixture.tsx", name: "grouped account switching, complete toolbar toggles and colored identity", suffix: "-switcher" },
  { file: "workspace-webkit.fixture.tsx", name: "editor portals, discard, focus, save errors and narrow layout", suffix: "" },
  { file: "shell-webkit.fixture.tsx", name: "unified frame, all routes, account switching and theme", suffix: "-shell" },
  { file: "site-picker-webkit.fixture.tsx", name: "website first page, navigation, native visibility and narrow layout", suffix: "-sites" },
]) test(`macOS WebKit: ${fixture.name}`, {
  skip: process.platform !== "darwin" ? "requires macOS WebKit and a desktop session" : false,
  timeout: 60000,
}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "niuniu-workspace-webkit-"));
  const evidenceBase = process.env.NIUNIU_WEBKIT_EVIDENCE;
  const evidence = evidenceBase && (fixture.suffix ? evidenceBase.replace(/\.json$/, "") + fixture.suffix + ".json" : evidenceBase);
  try {
    const entry = await readFile(new URL(`./${fixture.file}`, import.meta.url), "utf8");
    const bundle = await build({
      stdin: { contents: entry, resolveDir: path.join(project, "src"), loader: "tsx" },
      bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
      alias: { react: path.join(project, "node_modules/react"), "react-dom": path.join(project, "node_modules/react-dom") },
      define: { "process.env.NODE_ENV": '"production"' },
      loader: { ".css": "empty" },
      plugins: [{
        name: "test-only-native-ipc",
        setup(builder) {
          builder.onResolve({ filter: /^@tauri-apps\// }, (args) => ({ path: args.path, namespace: "fixture-ipc" }));
          builder.onLoad({ filter: /.*/, namespace: "fixture-ipc" }, () => ({
            contents: "export const invoke = (...args) => globalThis.__workspaceInvoke(...args); export const listen = async () => () => {}; export const open = async () => null; export const save = async () => null; export const openPath = async () => {}; export const openUrl = async () => {}; export const isTauri = () => false; export const getVersion = async () => { if (globalThis.__workspaceVersion) return globalThis.__workspaceVersion; throw new Error('test: no announcement'); }; export const UserAttentionType = {}; export const getCurrentWindow = () => ({});",
            loader: "js",
          }));
        },
      }],
    });
    const index = await readFile(path.join(project, "dist/index.html"), "utf8");
    const stylesheet = index.match(/href="\/(assets\/[^"]+\.css)"/)?.[1];
    assert.ok(stylesheet, "build the production UI before running WebKit regression");
    const css = `${await readFile(path.join(project, "dist", stylesheet), "utf8")}\n${await readFile(path.join(project, "src/pages/workspace/workspace.css"), "utf8")}`;
    await writeFile(path.join(directory, "test.css"), css);
    await writeFile(path.join(directory, "test.js"), bundle.outputFiles[0].text);
    await writeFile(path.join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="test.css"></head><body><div id="root"></div><script src="test.js"></script></body></html>');
    const host = path.join(directory, "workspace-webkit-host");
    await execute("clang", ["-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-framework", "AppKit", "-framework", "WebKit", fileURLToPath(new URL("./workspace-webkit-host.m", import.meta.url)), "-o", host]);
    let result;
    try {
      result = await execute(host, [path.join(directory, "index.html")], { timeout: 40000, maxBuffer: 1024 * 1024 });
    } catch (error) {
      result = { stdout: error.stdout || "", stderr: error.stderr || "", code: error.code ?? 1, signal: error.signal, killed: error.killed };
    }
    const report = {
      fixture: fixture.file, platform: process.platform, arch: process.arch, engine: "system WKWebView (launcher UI only)",
      ipc: "test-only deterministic fixtures; production IPC is verified separately",
      command: [host, path.join(directory, "index.html")], ...result,
    };
    if (evidence) {
      await mkdir(path.dirname(path.resolve(evidence)), { recursive: true });
      await writeFile(evidence, `${JSON.stringify(report, null, 2)}\n`);
    }
    console.log(result.stdout.trim() || result.stderr.trim());
    assert.equal(result.code ?? 0, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).status, "passed");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
