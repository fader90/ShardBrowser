import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Macintosh" },
});

const result = await build({
  entryPoints: [new URL("../../src/entities/profile/lib/useProfile.tsx", import.meta.url).pathname],
  bundle: true, write: false, format: "esm", platform: "node",
  plugins: [{
    name: "test-only-native-ipc",
    setup(builder) {
      builder.onResolve({ filter: /^@tauri-apps\// }, (args) => ({ path: args.path, namespace: "native-test" }));
      builder.onLoad({ filter: /.*/, namespace: "native-test" }, () => ({
        contents: `export const invoke = (...args) => globalThis.__profileLaunchInvoke(...args);
          export const open = async () => null; export const save = async () => null;
          export const openPath = async () => {};`,
        loader: "js",
      }));
    },
  }],
});
const directory = await mkdtemp(path.join(tmpdir(), "niuniu-profile-launch-"));
test.after(() => rm(directory, { recursive: true, force: true }));
test.after(() => {
  if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
  else delete globalThis.navigator;
});
const modulePath = path.join(directory, "profile.mjs");
await writeFile(modulePath, result.outputFiles[0].text);
const { useProfile } = await import(pathToFileURL(modulePath).href);

test("profile-list start always uses the shared single-window command", async () => {
  const calls = [];
  globalThis.__profileLaunchInvoke = async (command, args) => {
    calls.push({ command, args });
    if (command === "launch_single_window") return 812;
    throw new Error(`Unexpected launch IPC: ${command}`);
  };

  await useProfile.getState().startDefault({ id: "new-profile", name: "new-profile" });

  assert.deepEqual(calls.map(({ command }) => command), ["launch_single_window"]);
  assert.deepEqual(calls[0].args, { profileId: "new-profile" });
  assert.equal(useProfile.getState().startBusy.has("new-profile"), false);
});

test("profile-list start never silently falls back to an independent window", async () => {
  const calls = [];
  globalThis.__profileLaunchInvoke = async (command, args) => {
    calls.push({ command, args });
    if (command === "launch_single_window") throw new Error("native single-window host unavailable");
    if (command === "launch") return 813;
    throw new Error(`Unexpected launch IPC: ${command}`);
  };

  await useProfile.getState().startDefault({ id: "legacy-profile", name: "legacy-profile" });

  assert.deepEqual(calls.map(({ command }) => command), ["launch_single_window"]);
  assert.deepEqual(calls[0].args, { profileId: "legacy-profile" });
  assert.equal(useProfile.getState().startBusy.has("legacy-profile"), false);
});

test("profile-list start still stops the already-running profile", async () => {
  const calls = [];
  globalThis.__profileLaunchInvoke = async (command, args) => {
    calls.push({ command, args });
    if (command === "process_kill") return true;
    throw new Error(`Unexpected launch IPC: ${command}`);
  };
  useProfile.setState({ running: { "running-profile": Date.now() } });

  await useProfile.getState().startDefault({ id: "running-profile", name: "running-profile" });

  assert.deepEqual(calls.map(({ command }) => command), ["process_kill"]);
  useProfile.setState({ running: {} });
});

test("successful native launch and stop update confirmed state without waiting for polling", async () => {
  useProfile.setState({ running: {}, startBusy: new Set() });
  let finish;
  globalThis.__profileLaunchInvoke = async command => {
    if (command === "launch_single_window") return 900;
    if (command === "process_kill") return await new Promise(resolve => { finish = resolve; });
    throw new Error(command);
  };
  const profile = { id: "confirmed", name: "confirmed" };
  assert.equal(await useProfile.getState().startSingleWindow(profile), true);
  assert.ok(useProfile.getState().running.confirmed);
  const stopping = useProfile.getState().startSingleWindow(profile);
  assert.equal(useProfile.getState().startBusy.has("confirmed"), true);
  assert.equal(await useProfile.getState().startSingleWindow(profile), false, "double stop is coalesced");
  assert.ok(useProfile.getState().running.confirmed, "running remains until real stop completes");
  finish(true);
  assert.equal(await stopping, true);
  assert.equal(useProfile.getState().running.confirmed, undefined);
  assert.equal(useProfile.getState().startBusy.has("confirmed"), false);
});

test("failed native startup never publishes a running profile", async () => {
  useProfile.setState({ running: {}, startBusy: new Set() });
  globalThis.__profileLaunchInvoke = async () => { throw new Error("actual launch failure"); };
  assert.equal(await useProfile.getState().startSingleWindow({ id: "failed", name: "failed" }), false);
  assert.equal(useProfile.getState().running.failed, undefined);
  assert.equal(useProfile.getState().startBusy.has("failed"), false);
});

test("batch launch uses bounded single-window workers and preserves failed selection",async()=> {
 useProfile.setState({running:{},selected:new Set(['a','b','c','d','e']),startBusy:new Set(),bulkBusy:null});
 let active=0,max=0; const calls=[];
 globalThis.__profileLaunchInvoke=async(command,args)=> {
   if(command==='workspace_info')return {resources:{logicalCores:8,memoryGiB:16}};
   assert.equal(command,'launch_single_window');calls.push(args.profileId);max=Math.max(max,++active);
   await new Promise(resolve=>setTimeout(resolve,15));active--;
   if(args.profileId==='c')throw Error('startup failed');return 800;
 };
 const first=useProfile.getState().bulkLaunch();await useProfile.getState().bulkLaunch();await first;
 assert.equal(max,2);assert.equal(calls.length,5);assert.deepEqual([...useProfile.getState().selected],['c']);
 assert.deepEqual(Object.keys(useProfile.getState().running).sort(),['a','b','d','e']);assert.equal(useProfile.getState().startBusy.size,0);
});
test("batch launch serializes startup when machine resources are unavailable", async () => {
  useProfile.setState({ running: {}, selected: new Set(["a", "b", "c"]), startBusy: new Set(), bulkBusy: null });
  let active = 0, peak = 0;
  globalThis.__profileLaunchInvoke = async command => {
    if (command === "workspace_info") throw new Error("resource probe unavailable");
    assert.equal(command, "launch_single_window");
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return 800;
  };
  await useProfile.getState().bulkLaunch();
  assert.equal(peak, 1);
  assert.equal(Object.keys(useProfile.getState().running).length, 3);
  assert.equal(useProfile.getState().selected.size, 0);
});
test('batch stop confirms state with at most three workers and keeps failed profiles running',async()=> {
 useProfile.setState({running:{a:1,b:1,c:1,d:1},selected:new Set(['a','b','c','d']),bulkBusy:null});
 let active=0,max=0;
 globalThis.__profileLaunchInvoke=async(command,args)=> {
  if(command==='profile_list'||command==='proxy_list')return [];
  assert.equal(command,'process_kill');max=Math.max(max,++active);await new Promise(r=>setTimeout(r,15));active--;
  if(args.profileId==='b')throw Error('stop failed');return true;
 };
 await useProfile.getState().bulkStop();assert.equal(max,3);assert.deepEqual(Object.keys(useProfile.getState().running),['b']);assert.equal(useProfile.getState().startBusy.size,0);
});
