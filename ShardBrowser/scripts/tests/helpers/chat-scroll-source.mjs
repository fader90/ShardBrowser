import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const { parse } = createRequire(import.meta.url)('acorn');
export async function productionSource(file = process.env.CHAT_SCROLL_SOURCE || new URL('../../../src-tauri/browser-extension/shardx-web-assistant/content.js', import.meta.url)) {
  const source = await readFile(file, 'utf8');
  const body = parse(source, { ecmaVersion: 'latest' }).body[0].expression.callee.body.body;
  const functions = new Map(body.filter(node => node.type === 'FunctionDeclaration').map(node => [node.id.name, source.slice(node.start, node.end)]));
  return { source, functions, scheduler: functions.has('createChatWorkScheduler') };
}
export function schedulerScript(code) {
  if (code.scheduler) return `${code.functions.get('createChatWorkScheduler')}\nconst scheduler = createChatWorkScheduler({now:()=>Date.now(),setTimer:setTimeout,clearTimer:clearTimeout,isHidden:()=>document.hidden,isInvalidated:()=>runtimeState.invalidated,backgroundDelay:3000,run:scopes=>scopes.forEach(s=>record(s))}); globalThis.scheduleScan=(delay=80,scope='all')=>scheduler.schedule(delay,scope); globalThis.scroll=()=>scheduler.scrolling(); globalThis.visibility=()=>scheduler.visibility();`;
  return `let scanTimer=0,scanQueued=false,scanScopes=new Set(); ${code.functions.get('scheduleScan')}\nglobalThis.scheduleScan=scheduleScan; globalThis.scroll=()=>{};globalThis.visibility=()=>{if(!document.hidden)scheduleScan(0)};`;
}
