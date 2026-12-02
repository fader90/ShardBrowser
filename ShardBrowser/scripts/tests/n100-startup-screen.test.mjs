import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Windows' } });
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const load = async file => {
  const result = await build({entryPoints: [new URL(`../../src/${file}`, import.meta.url).pathname], bundle: true, write: false, format: 'esm', platform: 'node', plugins: [{ name: 'fixture-ipc', setup(b) {
    b.onResolve({filter: /^@tauri-apps\//}, a => ({path:a.path, namespace:'fixture'}));
    b.onLoad({filter:/.*/, namespace:'fixture'}, () => ({contents:'export const invoke = (...a) => globalThis.__n100Invoke(...a); export const open=async()=>null; export const save=async()=>null; export const openPath=async()=>{};', loader:'js'}));
  }}]});
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
};
const {fromStored,toStored}=await load('entities/profile/model/form.ts');
const original={_meta:{id:'p',gpu_preset_id:'fp'},screen:{width:1280,height:720,avail_width:1280,avail_height:680,device_pixel_ratio:1,custom:'keep'},window:{outer_width:1280},navigator:{user_agent:'Windows'}};
const donor={id:'fp',payload:{screen:{width:1920,height:1080,avail_width:1920,avail_height:1040,device_pixel_ratio:1.25},window:{outer_width:1920,inner_width:1920}}};
test('same-template save clears legacy resolution overrides and uses the complete fingerprint geometry',()=>{
 const saved=toStored(fromStored(original),donor);
 for(const [k,v] of Object.entries(donor.payload.screen)) assert.equal(saved.screen[k],v,k);
 assert.equal(saved.screen.custom,'keep');assert.equal(saved.window.outer_width,1920);
 assert.equal(original.screen.width,1280);
});
test('legacy inline fingerprints survive without a bound donor',()=>{
 const form=fromStored(original);assert.deepEqual(toStored(form,null).screen, {...original.screen,refresh_rate:60});
});
const {useProfile}=await load('entities/profile/lib/useProfile.tsx');
test('eight N100 batch starts serialize and never request foreground activation',async()=>{
 useProfile.setState({running:{},selected:new Set(Array.from({length:8},(_,i)=>`p${i}`)),startBusy:new Set(),bulkBusy:null});
 let active=0,peak=0;const starts=[];
 globalThis.__n100Invoke=async(command,args)=>{
   if(command==='workspace_info')return {resources:{logicalCores:4,memoryGiB:16}};
   assert.equal(command,'launch_single_window');starts.push(args);peak=Math.max(peak,++active);
   await new Promise(resolve=>setTimeout(resolve,2));active--;return 123;
 };
 await useProfile.getState().bulkLaunch();assert.equal(peak,1);assert.equal(starts.length,8);
 assert(starts.every(s=>s.activate===false),'background batch must not steal selected account');
 assert.equal(Object.keys(useProfile.getState().running).length,8);
});
test('Windows embed flags leave Chromium background renderer priority enabled',async()=>{
 const src=await readFile(new URL('../../src-tauri/src/native_host.rs',import.meta.url),'utf8');
 const body=src.match(/fn configure_windows[\s\S]*?\n}\n/)[0];
 assert(!body.includes('--disable-renderer-backgrounding'));
 assert(body.includes('--restore-last-session'));
});
test('running-profile save locks duplicate starts and refreshes actual process status after success or failure',async()=>{
 for(const fails of [false,true]){
  let release;const gate=new Promise(resolve=>release=resolve);let saves=0,statusReads=0;
  const commands=[];
  globalThis.__n100Invoke=async(command,args)=>{
   commands.push(command);
   if(command==='profile_accounts_validate'||command==='profile_accounts_save'||command==='profile_bind_proxy') return null;
   if(command==='profile_save'){
    saves++;await gate;if(fails)throw Error('saved; restart failed');return {id:'p',name:'profile'};
   }
   if(command==='profile_get')return {...original,name:'profile'};
   if(command==='profile_list'||command==='proxy_list')return [];
   if(command==='process_list'){statusReads++;return fails?[]:[{profile_id:'p',pid:321,uptime_ms:1000}];}
   throw Error(`Unexpected save IPC: ${command} ${JSON.stringify(args)}`);
  };
  useProfile.setState({draft:fromStored({...original,name:'profile'}),fingerprints:[donor],running:{p:1},startBusy:new Set(),saveBusy:false,folder:'all'});
  const first=useProfile.getState().saveDraft();
  assert(useProfile.getState().startBusy.has('p'));
  assert.equal(useProfile.getState().saveBusy,true);
  await useProfile.getState().saveDraft();
  release();await first;
  assert.equal(saves,1);assert.equal(statusReads,1);
  assert.equal(useProfile.getState().saveBusy,false);
  assert.equal(useProfile.getState().startBusy.has('p'),false);
  assert.equal(Boolean(useProfile.getState().running.p),!fails);
 }
});
