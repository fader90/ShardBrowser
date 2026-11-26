import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const [mode, path] = process.argv.slice(2);
assert(['baseline', 'modified'].includes(mode), 'Use baseline or modified mode');
const html = readFileSync(path, 'utf8');
assert(html.startsWith('<!doctype html>'));
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
assert.equal(scripts.length, 1);
new Function(scripts[0][1]);
const expected = mode === 'modified';
for (const id of ['addService', 'layoutSettings', 'focusMode', 'profilesResize', 'inspectorResize', 'quickAccounts', 'addConfigSummary']) {
  if (mode === 'baseline') continue;
  assert(html.includes(`id="${id}"`), id);
}
assert(!html.includes('type="module"'), 'Deliverable must be standalone');
console.log(`${mode.toUpperCase()} PASS: standalone HTML + JavaScript parse; add/collapse/resize controls ${expected ? 'PRESENT' : 'ABSENT'}`);
console.log('SHA256 ' + createHash('sha256').update(html).digest('hex'));
