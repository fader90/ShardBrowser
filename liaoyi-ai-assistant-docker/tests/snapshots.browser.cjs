const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process'),{chromium}=require('playwright');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const image=process.env.ADMIN_TEST_IMAGE || 'niuniu-snapshot-retention:1.6.48';
const token='test-only-snapshot-browser-1234567890',accountId='900000000001@c.us',chatId='5215500010001@c.us';
const out=path.resolve(process.env.SNAPSHOT_BROWSER_OUTPUT || path.join(__dirname,'../../artifacts/verification/snapshot-retention-1.6.48/browser'));
(async()=>{
 const alive=setInterval(()=>{},1000),dir=fs.mkdtempSync(path.join(os.tmpdir(),'snapshot-browser-'));let cid,browser;
 try{
  fs.mkdirSync(out,{recursive:true});fs.mkdirSync(path.join(dir,'data'));fs.mkdirSync(path.join(dir,'snapshots'));
  async function start(){
   cid=docker('run','--rm','-d','-p','127.0.0.1::8787','-v',path.join(dir,'data')+':/data','-v',path.join(dir,'snapshots')+':/snapshots','-e','CACHE_API_TOKEN='+token,'-e','WORKSPACE_ID=SAMPLE','-e','BACKUP_SNAPSHOT_DIR=/snapshots',image);
   const url='http://'+docker('port',cid,'8787/tcp');let ready=false;
   for(let i=0;i<200;i++){try{if((await fetch(url+'/health',{signal:AbortSignal.timeout(1000)})).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,50));}assert.equal(ready,true);return url;
  }
  let url=await start();
  const post=async(route,body)=>{const r=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});assert.equal(r.ok,true);return r.json();};
  await post('/v1/chats/backup',{accountId,chatId,name:'SAMPLE · 旧账号',capturedAt:Date.now(),messages:[{id:'old',direction:'incoming',text:'SAMPLE · 封号前正文'}]});
  const initial=await post('/admin/api/snapshots',{});assert.equal(initial.enabled,true);assert.equal(initial.storageMode,'compressed-dedup');
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url+'/admin/#config');await page.locator('#token').fill(token);await page.locator('#login-button').click();
  await page.waitForFunction(()=>document.querySelector('#snapshots-status')?.textContent.includes('快照已开启'));
  assert.match(await page.locator('#snapshots-status').textContent(),/压缩去重/);
  assert.match(await page.locator('#snapshots-list').textContent(),/\/snapshots\/events\/backup-events.jsonl/);
  assert.match(await page.locator('#snapshots-list').textContent(),/自动清理：每 6 小时/);
  assert.match(await page.locator('#snapshots-list').textContent(),/最近清理/);
  const before=await post('/admin/api/snapshots',{});await page.locator('#snapshots-create').click();
  await page.waitForFunction(()=>document.querySelector('#snapshots-status')?.textContent.includes('快照已开启')&&!document.querySelector('#snapshots-create').disabled);
  const after=await post('/admin/api/snapshots',{});assert.equal(after.total,before.total);
  await page.locator('#snapshots-list details').first().locator('summary').click();
  await page.locator('#snapshots-title').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'snapshot-panel-desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});await page.locator('#snapshots-title').scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:path.join(out,'snapshot-panel-mobile.png'),fullPage:true});
  // Remove/recreate the actual container while keeping both host bind directories.
  docker('stop',cid);cid=null;
  const snapshots=fs.readdirSync(path.join(dir,'snapshots')).filter(name=>name.startsWith('snapshot-'));assert.ok(snapshots.length>=2);
  const saved=snapshots.at(-1);assert.ok(fs.existsSync(path.join(dir,'snapshots',saved,'manifest.json')));
  url=await start();const rebooted=await post('/admin/api/snapshots',{});assert.equal(rebooted.total,after.total);
  const messages=await post('/admin/api/messages',{accountId,chatId});assert.equal(messages.messages[0].text,'SAMPLE · 封号前正文');
  const recovered=JSON.parse(docker('exec',cid,'node','scripts/data-transfer.mjs','restore','/snapshots/'+saved,'/data/recovery/test.db'));
  assert.ok(recovered.data.tables.chat_messages.rows>=1);
  const query=docker('exec',cid,'node','--input-type=module','-e',"import D from 'better-sqlite3';const d=new D('/data/recovery/test.db',{readonly:true});console.log(JSON.parse(d.prepare('SELECT value FROM chat_messages LIMIT 1').get().value).text);d.close();");assert.equal(query,'SAMPLE · 封号前正文');
  assert.deepEqual(errors,[]);
  console.log('PASS: Chrome cleanup policy/status/manual dedup/desktop/mobile; bind-mount container deletion/recreation preserved chat and snapshots; restored copy contains pre-ban text; no browser errors.');
 }finally{if(browser)await browser.close();if(cid)docker('stop',cid);fs.rmSync(dir,{recursive:true,force:true});clearInterval(alive);}
})().catch(e=>{console.error(e);process.exitCode=1;});
