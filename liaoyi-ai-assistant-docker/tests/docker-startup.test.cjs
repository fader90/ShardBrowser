const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const crypto=require('node:crypto');
const http=require('node:http');

const image=process.env.ADMIN_TEST_IMAGE || 'niuniu-admin:'+require('../package.json').version;
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
const token='test-only-startup-token-1234567890';
function request(url,body){
  return new Promise((resolve,reject)=>{
    const req=http.request(url,{method:body===undefined?'GET':'POST',agent:false,headers:body===undefined?{}:{'Content-Type':'application/json',Authorization:'Bearer '+token}},res=>{
      let raw='';res.setEncoding('utf8');res.on('data',chunk=>raw+=chunk);
      res.on('end',()=>{try{resolve({status:res.statusCode,data:JSON.parse(raw)});}catch(error){reject(error);}});
      res.on('error',reject);
    });
    req.on('error',reject);req.setTimeout(15000,()=>req.destroy(new Error('test request timeout')));
    if(body!==undefined)req.write(JSON.stringify(body));req.end();
  });
}
async function fixture(t,seed){
  const suffix=crypto.randomBytes(6).toString('hex'),volumes=['niuniu-config-test-'+suffix,'niuniu-data-test-'+suffix],container='niuniu-startup-test-'+suffix;
  for(const volume of volumes)docker('volume','create',volume);
  t.after(()=>{try{docker('rm','-f',container);}catch{}for(const volume of volumes)try{docker('volume','rm',volume);}catch{}});
  const mounts=['-v',volumes[0]+':/app/config/host','-v',volumes[1]+':/data'];
  if(seed)docker('run','--rm','--user','0','--entrypoint','node',...mounts,image,'--input-type=module','-e',seed);
  docker('run','-d','--name',container,'-p','127.0.0.1::8787',...mounts,'-e','CACHE_API_TOKEN='+token,'-e','BACKUP_ADMIN_TOKEN='+token,'-e','RUNTIME_CONFIG_PATH=/app/config/host/config/runtime.json','-e','RUNTIME_MODEL_CONFIG_PATH=/app/config/host/.env',image);
  let url;
  const updateUrl=()=>{url='http://127.0.0.1:'+JSON.parse(docker('inspect',container))[0].NetworkSettings.Ports['8787/tcp'][0].HostPort;};
  updateUrl();
  for(let i=0;i<100;i++){try{if((await request(url+'/health')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,50));}
  const post=async(route,body={})=>{
    const res=await request(url+route,body);
    assert.equal(res.status,200,JSON.stringify(res.data));return res.data;
  };
  const read=script=>JSON.parse(docker('exec','--user','0',container,'node','--input-type=module','-e',script));
  return {container,post,read,updateUrl};
}
test('root:600配置启动自动修复，服务UID1000、可热保存、重启保留自定义及数据库',async t=>{
  const fixtureConfig={ai:{temperature:0.7,rolePrompt:'保留自定义提示词'},backup:{}};
  const f=await fixture(t,[
    "import fs from 'node:fs';import Database from 'better-sqlite3';",
    "fs.mkdirSync('/app/config/host/config',{recursive:true});",
    "fs.writeFileSync('/app/config/host/config/runtime.json',"+JSON.stringify(JSON.stringify(fixtureConfig))+",{mode:0o600});",
    "fs.writeFileSync('/app/config/host/.env','GEMINI_DEFAULT_TEXT_MODEL=test-preserved-model\\nCACHE_DEFAULT_TTL_DAYS=7\\nCACHE_MAX_ENTRIES_PER_NAMESPACE=1000\\n',{mode:0o600});",
    "fs.writeFileSync('/app/config/host/unrelated.txt','不修改无关文件',{mode:0o600});",
    "fs.chmodSync('/app/config/host',0o700);fs.chmodSync('/app/config/host/config',0o700);",
    "const db=new Database('/data/cache.db');db.exec(\"CREATE TABLE startup_marker(value TEXT); INSERT INTO startup_marker VALUES ('preserved')\");db.close();"
  ].join('\n'));
  const config=await f.post('/v1/config',{accountId:'10001@c.us'});
  assert.equal(config.stale,false);assert.equal(config.config.ai.rolePrompt,'保留自定义提示词');
  const status=await f.post('/v1/service/status');assert.equal(status.runtimeEnv.stale,false);assert.equal(status.defaultModels.gemini.text,'test-preserved-model');
  const permissions=f.read([
    "import fs from 'node:fs';import Database from 'better-sqlite3';",
    "const files=['/app/config/host/.env','/app/config/host/config/runtime.json'];",
    "const db=new Database('/data/cache.db');",
    "console.log(JSON.stringify({uid:fs.readFileSync('/proc/1/status','utf8').match(/^Uid:\\s+(\\d+)/m)[1],files:files.map(p=>({uid:fs.statSync(p).uid,mode:fs.statSync(p).mode&0o777})),unrelated:fs.statSync('/app/config/host/unrelated.txt').uid,marker:db.prepare('SELECT value FROM startup_marker').get().value}));db.close();"
  ].join('\n'));
  assert.equal(permissions.uid,'1000');assert.equal(permissions.unrelated,0);assert.equal(permissions.marker,'preserved');
  for(const file of permissions.files){assert.equal(file.uid,1000);assert.equal(file.mode,0o600);}
  const editable=await f.post('/admin/api/runtime-config');editable.config.ai.temperature=0.4;
  await f.post('/admin/api/runtime-config',{config:editable.config});
  await f.post('/admin/api/model-config',{config:{CACHE_DEFAULT_TTL_DAYS:8}});
  docker('restart',f.container);
  f.updateUrl();
  for(let i=0;i<50;i++){try{await f.post('/v1/service/status');break;}catch{}await new Promise(r=>setTimeout(r,50));}
  const restarted=await f.post('/v1/config',{accountId:'10001@c.us'});
  assert.equal(restarted.stale,false);assert.equal(restarted.config.ai.temperature,0.4);assert.equal(restarted.config.ai.rolePrompt,'保留自定义提示词');
  assert.equal((await f.post('/v1/service/status')).cachePolicy.CACHE_DEFAULT_TTL_DAYS,8);
});
test('缺失配置首次启动生成完整默认值，初始化.env不写入凭证',async t=>{
  const f=await fixture(t);
  const config=await f.post('/v1/config',{accountId:'10001@c.us'});
  assert.equal(config.stale,false);assert.ok(config.config.ai.rolePrompt);assert.equal(config.config.ai.thinkingMode,'auto');
  const status=await f.post('/v1/service/status');assert.equal(status.runtimeEnv.stale,false);
  const result=f.read("import fs from 'node:fs';console.log(JSON.stringify({text:fs.readFileSync('/app/config/host/.env','utf8')}));");
  assert.doesNotMatch(result.text,/CACHE_API_TOKEN|BACKUP_ADMIN_TOKEN|GEMINI_API_KEY/);
});
