import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";

// Execute the real component handlers and API adapter with an isolated hook
// renderer. Only native dialogs/IPC and visual primitives are test doubles;
// no filesystem, accounts, browser processes or installed app are accessed.
const apiPath = fileURLToPath(new URL("../../src/entities/profile/model/api.ts", import.meta.url));
const result = await build({
  entryPoints: [fileURLToPath(new URL("../../src/features/manage-profiles/ui/WorkspaceTransfer.tsx", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic",
  plugins: [{ name: "isolated-native-boundary", setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path }) => {
      if (["react", "react/jsx-runtime", "@tauri-apps/plugin-dialog", "@tauri-apps/api/core", "@proxyshard/shardx-ui-kit"].includes(path)
        || /shared\/(icons|model\/toast|i18n)$/.test(path) || /entities\/profile$/.test(path)) {
        return { path, namespace: "transfer-test" };
      }
    });
    builder.onLoad({ filter: /.*/, namespace: "transfer-test" }, ({ path }) => {
      let contents;
      if (path === "react") contents = "export const useState=(v)=>globalThis.__transfer.useState(v); export const useRef=(v)=>globalThis.__transfer.useRef(v);";
      else if (path === "react/jsx-runtime") contents = "export const jsx=(type,props)=>({type,props}); export const jsxs=jsx; export const Fragment='Fragment';";
      else if (path === "@tauri-apps/plugin-dialog") contents = "export const open=(o)=>globalThis.__transfer.open(o); export const save=(o)=>globalThis.__transfer.save(o);";
      else if (path === "@tauri-apps/api/core") contents = "export const invoke=(...args)=>globalThis.__transfer.invoke(...args);";
      else if (path === "@proxyshard/shardx-ui-kit") contents = "export const Button='Button'; export const DialogModal='DialogModal';";
      else if (path.endsWith("shared/icons")) contents = "export const DownloadIcon='DownloadIcon'; export const UploadIcon='UploadIcon';";
      else if (path.endsWith("shared/model/toast")) contents = "export const toast={ok:(m)=>globalThis.__transfer.messages.push(['ok',m]),err:(m)=>globalThis.__transfer.messages.push(['error',m])};";
      else if (path.endsWith("shared/i18n")) contents = "export const useT=()=>((key,p)=>p?key+JSON.stringify(p):key);";
      else contents = `export * from ${JSON.stringify(apiPath)}; export const useProfile=(select)=>select(globalThis.__transfer.store); useProfile.getState=()=>globalThis.__transfer.store;`;
      return { contents, loader: "js", resolveDir: fileURLToPath(new URL("../../", import.meta.url)) };
    });
  } }],
});
const mod = { exports: {} };
new Function("module", "exports", result.outputFiles[0].text)(mod, mod.exports);
const { WorkspaceTransfer } = mod.exports;

function nodes(tree, predicate) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((node) => nodes(node, predicate));
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
}
function harness(selected = ["selected-A"]) {
  const slots = []; let cursor = 0;
  const h = {
    store: { selected: new Set(selected) }, calls: [], messages: [], timers: [], running: [],
    save: async () => "/synthetic/selected.zip", open: async () => "/synthetic/input.zip",
    preview: { version: 5, files: 3, bytes: 100, config_files: 0, profiles: 1, user_data_files: 1, extensions_files: 0, trash_files: 0, portable_cookie_files: 1, integrity_verified: true, scope: "profiles", profile_entries: [{ id: "selected-A", name: "Synthetic A", conflict: false }], archive_sha256: "synthetic-preview-sha" },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], (next) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    async invoke(command, args) {
      h.calls.push([command, args]);
      if (command === "process_list") return h.running.map((profile_id) => ({ profile_id }));
      if (command === "process_kill") { h.running = h.running.filter((id) => id !== args.profileId); return true; }
      if (command === "workspace_preview") return h.preview;
      if (command === "workspace_import" || command === "workspace_restore") return { files: 3, bytes: 100, portable_cookie_profiles: 1, backup_path: "/synthetic/backup" };
      return 100;
    },
    render() { cursor = 0; globalThis.__transfer = h; return WorkspaceTransfer({ children: h.layout }); },
    button(key) {
      const found = nodes(h.render(), (n) => n.type === "Button" && String(n.props.children).startsWith(`workspaceTransfer.${key}`));
      assert.equal(found.length, 1, key); return found[0].props;
    },
    dialog() { const found = nodes(h.render(), (n) => n.type === "DialogModal"); assert.equal(found.length, 1); return found[0].props; },
  };
  globalThis.__transfer = h;
  globalThis.window = { setTimeout: (fn, ms) => { h.timers.push([fn, ms]); }, location: { reload: () => { throw new Error("tests must not reload"); } } };
  return h;
}

test("single and multiple selections reach the real IPC adapter without a full backup", async () => {
  for (const selected of [["selected-A"], ["selected-A", "selected-B"]]) {
    const h = harness(selected); h.running = ["unselected-running"];
    await h.button("exportButton").onClick();
    assert.deepEqual(h.calls.filter(([c]) => c === "workspace_export"), [["workspace_export", { path: "/synthetic/selected.zip", profileIds: selected }]]);
    assert.ok(!h.calls.some(([c]) => ["process_kill", "workspace_backup"].includes(c)));
  }
});

test("empty selection is disabled and its handler cannot fall back to full backup", async () => {
  const h = harness([]); const button = h.button("exportButton");
  assert.equal(button.disabled, true); await button.onClick();
  assert.deepEqual(h.calls, []); assert.equal(h.messages[0][0], "error");
});

test("selection snapshot survives native save dialog and suppresses duplicate clicks", async () => {
  const h = harness(); let finishSave;
  h.save = () => new Promise((resolve) => { finishSave = resolve; });
  const click = h.button("exportButton").onClick; const pending = click();
  await Promise.resolve();
  h.store.selected = new Set(["later-B"]); await click();
  finishSave("/synthetic/snapshot.zip"); await pending;
  assert.deepEqual(h.calls.filter(([c]) => c === "workspace_export"), [["workspace_export", { path: "/synthetic/snapshot.zip", profileIds: ["selected-A"] }]]);
});

test("close confirmation only stops snapshotted selected browsers, not other running profiles", async () => {
  const h = harness(); h.running = ["selected-A", "unselected-running"];
  await h.button("exportButton").onClick();
  assert.ok(!h.calls.some(([c]) => c === "workspace_export"));
  h.store.selected = new Set(["unselected-running"]);
  await h.dialog().onConfirm();
  assert.deepEqual(h.calls.filter(([c]) => c === "process_kill"), [["process_kill", { profileId: "selected-A" }]]);
  assert.deepEqual(h.running, ["unselected-running"]);
  assert.deepEqual(h.calls.find(([c]) => c === "workspace_export")[1].profileIds, ["selected-A"]);
});

test("cancelling close confirmation or save never exports; a later retry is allowed", async () => {
  const h = harness(); h.running = ["selected-A"];
  await h.button("exportButton").onClick(); h.dialog().onCancel();
  h.running = []; h.save = async () => null;
  await h.button("exportButton").onClick();
  assert.ok(!h.calls.some(([c]) => c === "workspace_export" || c === "process_kill"));
  h.save = async () => "/synthetic/retry.zip"; await h.button("exportButton").onClick();
  assert.equal(h.calls.filter(([c]) => c === "workspace_export").length, 1);
});

test("ordinary import sends merge and preview checksum, never full restore", async () => {
  const h = harness(); await h.button("importButton").onClick();
  await h.dialog().onConfirm();
  assert.deepEqual(h.calls.find(([c]) => c === "workspace_import"), ["workspace_import", { path: "/synthetic/input.zip", overwrite: false, expectedSha256: h.preview.archive_sha256 }]);
  assert.ok(!h.calls.some(([c]) => c === "workspace_restore"));
});

test("matching IDs require explicit checkbox consent, and unconfirmed preview can cancel", async () => {
  const h = harness(); h.preview.profile_entries[0].conflict = true;
  await h.button("importButton").onClick();
  assert.equal(h.dialog().isDisabled, true); await h.dialog().onConfirm();
  assert.ok(!h.calls.some(([c]) => c === "workspace_import"));
  h.dialog().onCancel(); assert.equal(nodes(h.render(), (n) => n.type === "DialogModal").length, 0);
  await h.button("importButton").onClick();
  nodes(h.render(), (n) => n.type === "input")[0].props.onChange({ target: { checked: true } });
  assert.equal(h.dialog().isDisabled, false); await h.dialog().onConfirm();
  assert.equal(h.calls.find(([c]) => c === "workspace_import")[1].overwrite, true);
});

test("full restore is separate, rejects scoped ZIP, and requires explicit confirmation", async () => {
  const h = harness(); await h.button("fullRestore").onClick();
  assert.equal(h.messages[0][0], "error"); assert.equal(nodes(h.render(), (n) => n.type === "DialogModal").length, 0);
  h.preview.scope = "workspace"; await h.button("fullRestore").onClick();
  await h.dialog().onConfirm(); assert.ok(!h.calls.some(([c]) => c === "workspace_restore"));
  nodes(h.render(), (n) => n.type === "input")[0].props.onChange({ target: { checked: true } });
  await h.dialog().onConfirm();
  assert.deepEqual(h.calls.find(([c]) => c === "workspace_restore"), ["workspace_restore", { path: "/synthetic/input.zip", expectedSha256: h.preview.archive_sha256 }]);
});

test("only the explicit full backup control invokes workspace_backup", async () => {
  const h = harness([]); await h.button("fullBackup").onClick();
  assert.deepEqual(h.calls.find(([c]) => c === "workspace_backup"), ["workspace_backup", { path: "/synthetic/selected.zip" }]);
  assert.ok(!h.calls.some(([c]) => c === "workspace_export"));
});

function splitControls(h) {
  h.layout = ({ importButton, exportButton, backupTools }) => [
    { type: "header-slot", props: { children: importButton } },
    { type: "selection-slot", props: { children: h.store.selected.size > 0 ? exportButton : null } },
    { type: "backup-slot", props: { children: backupTools } },
  ];
}

test("split controls put ZIP import in header and ZIP export only in selected actions", () => {
  const h = harness([]); splitControls(h);
  assert.equal(nodes(h.render(), n => n.type === "header-slot")[0].props.children.props.children, "workspaceTransfer.importButton");
  assert.equal(nodes(h.render(), n => n.type === "Button" && String(n.props.children).startsWith("workspaceTransfer.exportButton")).length, 0);
  h.store.selected.add("selected-A");
  assert.equal(h.button("exportButton").size, "2xsmall");
  assert.equal(nodes(h.render(), n => n.type === "selection-slot")[0].props.children.type, "span");
  assert.equal(h.button("importButton").size, "small");
});

test("clearing selection cannot discard ZIP close confirmation or change snapshotted IDs", async () => {
  const h = harness(); splitControls(h); h.running = ["selected-A", "unselected-running"];
  await h.button("exportButton").onClick();
  h.store.selected.clear();
  assert.equal(nodes(h.render(), n => n.type === "Button" && String(n.props.children).startsWith("workspaceTransfer.exportButton")).length, 0);
  assert.equal(h.button("importButton").disabled, true);
  await h.button("importButton").onClick();
  assert.ok(!h.calls.some(([c]) => c === "workspace_preview"));
  await h.dialog().onConfirm();
  assert.deepEqual(h.calls.find(([c]) => c === "workspace_export"), ["workspace_export", { path: "/synthetic/selected.zip", profileIds: ["selected-A"] }]);
  assert.deepEqual(h.running, ["unselected-running"]);
  assert.equal(h.button("importButton").disabled, false);
});

test("split header import retains checksum confirmation while selection controls disappear", async () => {
  const h = harness(); splitControls(h);
  await h.button("importButton").onClick(); h.store.selected.clear();
  await h.dialog().onConfirm();
  assert.deepEqual(h.calls.find(([c]) => c === "workspace_import"), ["workspace_import", { path: "/synthetic/input.zip", overwrite: false, expectedSha256: h.preview.archive_sha256 }]);
  assert.ok(!h.calls.some(([c]) => c === "workspace_restore"));
});
