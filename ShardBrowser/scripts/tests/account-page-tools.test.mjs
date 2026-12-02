import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
const login=await readFile(new URL('../../src-tauri/src/native_host/page_login.js',import.meta.url),'utf8');
const environment=await readFile(new URL('../../src-tauri/src/native_host/page_environment.js',import.meta.url),'utf8');
function page(url,html) {const dom=new JSDOM(html,{url,runScripts:'outside-only'});dom.window.HTMLElement.prototype.getClientRects=function(){return [{width:100,height:20}];};return dom;}
test('login is bound to the exact account origin and never overwrites existing user input',()=> {
 const dom=page('https://example.com/login','<form method="post"><input name="email"><input type="password"></form>');
 const run=dom.window.eval(`(${login})`);let submits=0;dom.window.HTMLFormElement.prototype.requestSubmit=function(){submits++;};
 assert.equal(run({origin:'https://other.example',username:'test',password:'fixture'}).status,'originMismatch');
 assert.equal(dom.window.document.querySelector('input').value,'');
 let changes=0;dom.window.document.addEventListener('input',()=>changes++);
 assert.equal(run({origin:'https://example.com',username:'test',password:'fixture'}).status,'submitted');assert.equal(submits,1);assert.equal(changes,2);
 assert.equal(run({origin:'https://example.com',username:'new',password:'new'}).status,'alreadyFilled');assert.equal(dom.window.document.querySelector('input').value,'test');
 dom.window.close();
});
test('2FA, cross-origin form actions and GET submissions are left for website confirmation',()=> {
 for(const html of ['<input autocomplete="one-time-code">','<form method="get"><input type="password"></form>','<form method="post" action="https://other.example"><input type="password"></form>']){
  const dom=page('https://example.com/',html);let submits=0;dom.window.HTMLFormElement.prototype.requestSubmit=function(){submits++;};
  const result=dom.window.eval(`(${login})`)({origin:'https://example.com',username:'test',password:'fixture'});assert.ok(['filled','verificationRequired'].includes(result.status));assert.equal(submits,0);dom.window.close();
 }
});
test('environment reports observed navigator and explicit WhatsApp registration state',()=> {
 const dom=page('https://web.whatsapp.com/','<title>WhatsApp</title>');
 dom.window.require=()=>({isRegistered:()=>false});let state=dom.window.eval(environment);assert.equal(state.login,'loggedOut');assert.equal(state.url,'https://web.whatsapp.com/');assert.equal(state.userAgent,dom.window.navigator.userAgent);
 dom.window.require=()=>({isRegistered:()=>true});assert.equal(dom.window.eval(environment).login,'loggedIn');
 delete dom.window.require;assert.equal(dom.window.eval(environment).login,'unsupported');dom.window.close();
});
