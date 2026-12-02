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
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Macintosh" }, configurable: true });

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

test("unread pushes supersede a pending process poll and ignore stopped or malformed events", async () => {
  const response = pending();
  globalThis.__editorTestInvoke = (command) => {
    assert.equal(command, "process_list");
    return response.promise;
  };
  useProfile.setState({ running: { live: 100 }, unreadCounts: { live: 1 } });
  const stop = useProfile.getState().startProcessPolling();
  useProfile.getState().receiveUnread("live", 7);
  response.resolve([{ profile_id: "live", uptime_ms: 1, unread_count: 1, upstream_proxy: false }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(useProfile.getState().unreadCounts.live, 7, "old process snapshot cannot overwrite a newer event");
  const before = useProfile.getState().unreadCounts;
  useProfile.getState().receiveUnread("stopped", 9);
  useProfile.getState().receiveUnread("live", NaN);
  useProfile.getState().receiveUnread("live", 10000);
  assert.equal(useProfile.getState().unreadCounts, before);
  useProfile.getState().receiveUnread("live", 0);
  assert.equal(useProfile.getState().unreadCounts.live, 0);
  stop();
});
test("an older profile load cannot overwrite the latest editor or reopen a cancelled editor", async () => {
  const requests = new Map();
  globalThis.__editorTestInvoke = (command, args) => {
    if (command === "profile_accounts_get") return [];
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
    if (command === "profile_accounts_get") return [];
    if (command === "profile_accounts_validate" || command === "profile_accounts_save") return null;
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

test('Cookie failure preserves the assigned profile id and draft for retry without duplicate creation',async()=> {
 let creates=0;const payloads=[];
 globalThis.__editorTestInvoke=async(command,args)=> {
  if(command==='profile_accounts_validate'||command==='profile_accounts_save'||command==='profile_bind_proxy')return null;
  if(command==='profile_save'){payloads.push(args.payload);if(!args.payload._meta.id)creates++;return {id:'saved',name:'saved'};}
  if(command==='profile_get')return {_meta:{id:'saved',rev:4},name:'saved'};
  if(command==='cookies_import')throw Error('fixture: disk rejected');
  if(command==='profile_list')return [{id:'saved'}];if(command==='proxy_list')return [];
  throw Error(command);
 };
 useProfile.getState().newProfile();let draft=useProfile.getState().draft;
 useProfile.setState({draft:{...draft,name:'test',cookies_text:'[{"domain":"example.com","name":"sid","value":"test"}]'}});
 await useProfile.getState().saveDraft();assert.equal(useProfile.getState().draft.id,'saved');assert.equal(useProfile.getState().draft.rev,4);
 await useProfile.getState().saveDraft();assert.equal(creates,1);assert.equal(payloads.length,2);assert.equal(useProfile.getState().expanded,'saved');assert.equal(useProfile.getState().saveBusy,false);
});
test('invalid Cookie input does not save configuration and failed vault load cannot erase accounts',async()=> {
 const calls=[];globalThis.__editorTestInvoke=async(command,args)=>{calls.push(command);if(command==='profile_accounts_validate')return null;if(command==='profile_accounts_get')throw Error('vault authentication failed');if(command==='profile_get')return raw(args.id);throw Error(command);};
 useProfile.getState().newProfile();useProfile.setState({draft:{...useProfile.getState().draft,cookies_text:'bad'}});
 await useProfile.getState().saveDraft();assert.ok(!calls.includes('profile_save'));assert.ok(useProfile.getState().draft);
 useProfile.getState().cancelEdit();await useProfile.getState().expand('bad-vault');assert.equal(useProfile.getState().draft,null);assert.equal(useProfile.getState().expanded,null);
});
