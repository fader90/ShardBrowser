import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
const result = await build({entryPoints:[new URL('../../src/pages/workspace/nativeViewport.ts',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'node'});
const {createNativeViewportQueue}=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
const tick=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
function fixture(send) {
 const jobs=new Map(),calls=[],errors=[];let seq=0,recovered=0;
 const queue=createNativeViewportQueue({send:frame=>{calls.push(frame);return send(frame)},onError:e=>errors.push(String(e)),onRecovered:()=>recovered++,setTimer:(fn,delay)=>{jobs.set(++seq,{fn,delay});return seq},clearTimer:id=>jobs.delete(id)});
 return {queue,jobs,calls,errors,get recovered(){return recovered},async timer(){const [id,job]=jobs.entries().next().value;jobs.delete(id);job.fn();await tick()}};
}
test('transient failure retries identical visible geometry and clears its error on acknowledgement',async()=>{
 let attempts=0;const f=fixture(async()=>{if(++attempts===1)throw Error('stale native viewport')});
 f.queue.submit({visible:true,width:800});await tick();assert.equal(f.jobs.size,1);assert.equal(f.recovered,0);
 await f.timer();assert.equal(f.calls.length,2);assert.equal(f.recovered,1);assert.equal(f.jobs.size,0);
 f.queue.submit({visible:true,width:800});await tick();assert.equal(f.calls.length,2);f.queue.dispose();
});
test('newest hide/show frame wins over a failed in-flight frame',async()=>{
 const request=deferred();let n=0;const f=fixture(()=>++n===1?request.promise:Promise.resolve());
 f.queue.submit({visible:false,width:800});f.queue.submit({visible:true,width:900});request.reject(Error('window changing'));await tick();
 assert.deepEqual(f.calls,[{visible:false,width:800},{visible:true,width:900}]);assert.equal(f.jobs.size,0);f.queue.dispose();
});
test('permanent failure stops after four retries but permits a later explicit retry',async()=>{
 const f=fixture(async()=>{throw Error('native container closed')});f.queue.submit({visible:true});await tick();
 const delays=[];while(f.jobs.size){delays.push([...f.jobs.values()][0].delay);await f.timer()}
 assert.deepEqual(delays,[150,300,600,1200]);assert.equal(f.calls.length,5);
 f.queue.submit({visible:true});await tick();assert.equal(f.calls.length,6);f.queue.dispose();assert.equal(f.jobs.size,0);
});
test('unmount cancels retries and ignores late completion for the old account',async()=>{
 const request=deferred();const f=fixture(()=>request.promise);f.queue.submit({session:'old',visible:true});f.queue.dispose();
 request.reject(Error('old session'));await tick();assert.equal(f.errors.length,0);assert.equal(f.jobs.size,0);assert.equal(f.recovered,0);
});
test('return to the previously applied frame is not dropped while a different frame is in flight',async()=>{
 const request=deferred();let n=0;const f=fixture(()=>++n===2?request.promise:Promise.resolve());
 f.queue.submit({visible:true});await tick();f.queue.submit({visible:false});f.queue.submit({visible:true});request.resolve();await tick();
 assert.deepEqual(f.calls,[{visible:true},{visible:false},{visible:true}]);f.queue.dispose();
});
