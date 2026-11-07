const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {webcrypto}=require('node:crypto');
function fixture(status,result){
  const calls=[],values={'shardx.sync.connection.v1':{enabled:true,url:'https://sample.test',token:'SAMPLE-test-token-with-at-least-24-chars'}};
  const c=vm.createContext({URL,AbortSignal,TextEncoder,crypto:webcrypto,
    chrome:{storage:{local:{get(key,cb){cb({[key]:values[key]});},set(data,cb){Object.assign(values,data);cb();}}},runtime:{}},
    fetch:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return {ok:status===200,status,json:async()=>result};},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../sync-client.js'),'utf8'),c);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../sync-background.js'),'utf8'),c);
  return {c,calls};
}
test('old service missing history lookup produces actionable version and endpoint error',async()=>{
  const {c,calls}=fixture(404,{ok:false,error:'接口不存在'});
  await assert.rejects(c.syncHandle({type:'shardx-backup-match',accountId:'10001@c.us',query:'525512345678'}),/sample\.test.*\/v1\/chats\/lookup.*HTTP 404.*1\.6\.47/);
  assert.equal(calls.length,1,'do not query admin APIs or fall back to names');
});
test('authentication failure retains token error and successful lookup retains exact phone and bounded limit',async()=>{
  const bad=fixture(401,{ok:false,error:'未授权'});
  await assert.rejects(bad.c.syncHandle({type:'shardx-backup-match',accountId:'10001@c.us',query:'525512345678'}),/访问令牌无效/);
  const good=fixture(200,{ok:true,matches:[{chatId:'525512345678@c.us',phone:'525512345678'}]});
  const result=await good.c.syncHandle({type:'shardx-backup-match',accountId:'10001@c.us',query:'525512345678',limit:500});
  assert.equal(result.matches[0].phone,'525512345678');assert.equal(good.calls[0].body.limit,50);
});
