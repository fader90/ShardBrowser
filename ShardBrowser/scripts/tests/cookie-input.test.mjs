import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const bundle = await build({ entryPoints: [new URL('../../src/entities/profile/lib/cookieInput.ts',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'node' });
const { parseCookieInput: parse } = await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const now = 1800000000;
test('Chrome JSON aliases and session cookies normalize without losing values',() => {
 const [cookie] = parse(JSON.stringify({cookies:[{domain:'.example.com',name:'sid',value:'a=b',httpOnly:true,secure:true,sameSite:'no_restriction',expirationDate:now+100}]}),'',now);
 assert.deepEqual(cookie,{domain:'.example.com',name:'sid',value:'a=b',path:'/',expires:now+100,http_only:true,secure:true,same_site:'None'});
 assert.equal(parse('[{"domain":"example.com","name":"a","value":"b","expires":-1}]','',now)[0].expires,undefined);
});
test('Netscape HttpOnly and Cookie headers use the selected website',() => {
 const [c] = parse('# Netscape HTTP Cookie File\n#HttpOnly_.example.com\tTRUE\t/\tTRUE\t1800000100\tsid\ta=b','',now);
 assert.equal(c.http_only,true);assert.equal(c.expires,now+100);assert.equal(c.value,'a=b');
 assert.equal(parse('Cookie: sid=a=b; lang=en','https://example.com/')[0].value,'a=b');
 assert.throws(()=>parse('sid=a'),/网站/);
});
test('invalid, expired, duplicate and insecure prefixed cookies are rejected',()=> {
 const c={domain:'example.com',name:'sid',value:'a'};
 for (const patch of [{domain:'..'},{name:'bad;name'},{value:'a\nb'},{expires:now-1},{expires:now*1000},{sameSite:'None'},{name:'__Host-sid',secure:true,domain:'.example.com'},{sameSite:'invalid'}]) assert.throws(()=>parse(JSON.stringify([{...c,...patch}]),'',now));
 assert.throws(()=>parse(JSON.stringify([c,c]),'',now),/重复/);
 assert.throws(()=>parse('{broken}'),/JSON/);
});
