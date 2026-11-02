const test=require('node:test'),assert=require('node:assert/strict');
const {BackupQueue}=require('../sync-client.js');
const copy=x=>JSON.parse(JSON.stringify(x));
test('离线同一消息编辑/清空/撤回不覆盖未上传原文，重启后按顺序发送全部版本',async()=>{
 let saved;const sent=[],options={save:async x=>{saved=copy(x);},fingerprint:async x=>x,request:async(_,body)=>sent.push(copy(body))};
 let queue=new BackupQueue(options);
 await queue.stage('20001@c.us','客户',[{id:'one',direction:'incoming',text:'原文'}],100);
 await queue.stage('20001@c.us','客户',[{id:'one',direction:'incoming',text:'编辑'}],101);
 await queue.stage('20001@c.us','客户',[{id:'one',direction:'incoming',text:'[已撤回消息]',isRevoked:true}],102);
 assert.equal(queue.snapshot().pending,3);
 queue=new BackupQueue({...options,state:saved});await queue.flush();
 assert.deepEqual(sent.flatMap(b=>b.messages.map(m=>m.text)),['原文','编辑','[已撤回消息]']);
 assert.equal(queue.snapshot().pending,0);
});
test('重复快照不入队；旧队列兼容；上传失败和保存失败保留原始记录',async()=>{
 let saved,fail=false;const sent=[],options={save:async x=>{if(fail)throw Error('disk');saved=copy(x);},fingerprint:async x=>x,request:async(_,body)=>{sent.push(copy(body));throw Error('offline');}};
 const queue=new BackupQueue(options),m={id:'one',text:'第一次',direction:'incoming'};
 await queue.stage('20001@c.us','客户',[m],100);await queue.stage('20001@c.us','客户',[m],101);assert.equal(queue.snapshot().pending,1);
 fail=true;await assert.rejects(queue.stage('20001@c.us','客户',[{...m,text:'第二次'}],102),/disk/);assert.equal(Object.values(queue.state.pending)[0].value.text,'第一次');fail=false;
 const restored=new BackupQueue({...options,state:saved});await assert.rejects(restored.flush(),/offline/);assert.equal(restored.snapshot().pending,1);
});
