const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=process.env.CUSTOMER_IDENTITY_SOURCE_DIR || path.join(__dirname,'..');
const reference=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/customer-editor-1.7.70.json'),'utf8'));
for(const [id,original] of Object.entries(reference.functions)){
 test('恢复原1.7.70客户编辑代码：'+id,()=>{
  const [file,name]=id.split(':');const source=fs.readFileSync(path.join(root,file),'utf8');
  const match=source.match(new RegExp('^  (?:async )?function '+name+'\\(','m'));assert.ok(match,name);
  const actual=source.slice(match.index,source.indexOf('\n  }',match.index)+4);
  assert.equal(crypto.createHash('sha256').update(actual).digest('hex'),crypto.createHash('sha256').update(original).digest('hex'),'必须使用原包函数，不再叠加修补');
 });
}
