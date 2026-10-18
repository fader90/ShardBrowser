// Reproducible interoperability cases. Only public keys and signed test claims
// are committed; no production key or actual customer activation is involved.
import { generateKeyPairSync, sign, createHmac } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const device_id = 'a'.repeat(64);
const now = 1800000000;
const base = { iss: 'niuniu-license', aud: 'niuniu-desktop', sub: 'test-license', iat: now, exp: now + 604800, refresh_after: now + 86400, expires_at: null, device_id, activation_id: 'test-activation', label: 'Test only', status: 'active' };
const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
function token(body, key = privateKey) { const raw = b64({ alg: 'EdDSA', typ: 'JWT' }) + '.' + b64(body); return raw + '.' + sign(null, Buffer.from(raw), key).toString('base64url'); }
const active = token(base);
const f = { public_key: publicKey.export({ type: 'spki', format: 'pem' }), device_id, active,
  revoked: token({ ...base, status: 'revoked' }), expired: token({ ...base, status: 'expired', expires_at: now - 1 }),
  tampered: active.split('.')[0] + '.' + b64({ ...base, label: 'Altered' }) + '.' + active.split('.')[2],
  wrong_key: token(base, other.privateKey), excess_grace: token({ ...base, exp: now + 604801 }),
  wrong_audience: token({ ...base, aud: 'other-app' }),
};
const hsRaw = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64(base);
f.hs256 = hsRaw + '.' + createHmac('sha256', 'test-only').update(hsRaw).digest('base64url');
mkdirSync(new URL('../src-tauri/test-fixtures/', import.meta.url), { recursive: true });
writeFileSync(new URL('../src-tauri/test-fixtures/license.json', import.meta.url), JSON.stringify(f, null, 2) + '\n');
