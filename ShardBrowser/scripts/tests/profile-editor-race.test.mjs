import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};

const result = await build({
  entryPoints: [new URL("../../src/entities/profile/lib/useProfile.tsx", import.meta.url).pathname],
  bundle: true, write: false, format: "esm", platform: "node",
  plugins: [{
    name: "test-only-native-ipc",
    setup(builder) {
      builder.onResolve({ filter: /^@tauri-apps\// }, (args) => ({ path: args.path, namespace: "native-test" }));
      builder.onLoad({ filter: /.*/, namespace: "native-test" }, () => ({
        contents: `export const invoke = (...args) => globalThis.__editorTestInvoke(...args);
          export const open = async () => null; export const save = async () => null;
          export const openPath = async () => {};`,
        loader: "js",
      }));
    },
  }],
});
const directory = await mkdtemp(join(tmpdir(), "niuniu-editor-test-"));
test.after(() => rm(directory, { recursive: true, force: true }));
const modulePath = join(directory, "editor.mjs");
await writeFile(modulePath, result.outputFiles[0].text);
const { useProfile } = await import(pathToFileURL(modulePath).href);
const raw = (id) => ({ _meta: { id, rev: 1, extensions: ["original-extension"] }, name: id, custom: { keep: true } });
const pending = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

test("an older profile load cannot overwrite the latest editor or reopen a cancelled editor", async () => {
  const requests = new Map();
  globalThis.__editorTestInvoke = (command, args) => {
    assert.equal(command, "profile_get");
    const request = pending(); requests.set(args.id, request); return request.promise;
  };
  useProfile.getState().cancelEdit();
  const a = useProfile.getState().expand("a");
  const b = useProfile.getState().expand("b");
  requests.get("b").resolve(raw("b")); await b;
  requests.get("a").resolve(raw("a")); await a;
  assert.equal(useProfile.getState().draft.id, "b");
  const c = useProfile.getState().expand("c");
  useProfile.getState().cancelEdit();
  requests.get("c").resolve(raw("c")); await c;
  assert.equal(useProfile.getState().draft, null);
  assert.equal(useProfile.getState().expanded, null);
});

test("a save finishing after a new draft opens cannot close or overwrite it", async () => {
  const save = pending();
  let payload;
  globalThis.__editorTestInvoke = async (command, args) => {
    if (command === "profile_get") return raw(args.id);
    if (command === "profile_save") { payload = args.payload; return save.promise; }
    if (command === "profile_bind_proxy") return null;
    if (command === "profile_list" || command === "proxy_list") return [];
    throw new Error(`Unexpected test IPC: ${command}`);
  };
  useProfile.getState().cancelEdit();
  await useProfile.getState().expand("a");
  const saving = useProfile.getState().saveDraft();
  useProfile.getState().newProfile();
  const newDraft = useProfile.getState().draft;
  save.resolve({ id: "a", name: "a" });
  await saving;
  assert.deepEqual(payload.custom, { keep: true });
  assert.deepEqual(payload._meta.extensions, ["original-extension"]);
  assert.equal(useProfile.getState().draft, newDraft);
  assert.equal(useProfile.getState().expanded, "__new__");
});
