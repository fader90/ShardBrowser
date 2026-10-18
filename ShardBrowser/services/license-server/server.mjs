import { createServer } from 'node:http';
import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LicenseStore, LicenseError, constantEquals } from './store.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const SERVICE_VERSION = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version;
export function createLicenseServer({ dataDir, privateKey, adminToken, clock, rateLimit = 120, expectedPublicKey }) {
  if (typeof adminToken !== 'string' || adminToken.length < 32 || adminToken.startsWith('replace-')) throw new Error('ADMIN_TOKEN must contain at least 32 random characters');
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 private key');
  if (expectedPublicKey && createPublicKey(key).export({ type: 'spki', format: 'pem' }).trim() !== expectedPublicKey.trim()) throw new Error('Signing key does not match shipped client public key');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const store = new LicenseStore(join(dataDir, 'licenses.sqlite'), key, clock);
  const buckets = new Map();
  const failedAuth = new Map();
  const captchas = new Map();
  const staticFiles = new Map([
    ['/admin/', ['admin/index.html', 'text/html; charset=utf-8']],
    ['/admin/app.js', ['admin/app.js', 'text/javascript; charset=utf-8']],
    ['/admin/style.css', ['admin/style.css', 'text/css; charset=utf-8']],
    ['/admin/auth.css', ['admin/auth.css', 'text/css; charset=utf-8']],
  ].map(([path, [file, type]]) => [path, [readFileSync(join(here, file)), type]]));
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(), usb=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && path === '/health') return json(res, 200, { ok: true, service: 'niuniu-license', version: SERVICE_VERSION });
      if (req.method === 'GET' && staticFiles.has(path)) {
        const [body, type] = staticFiles.get(path);
        res.writeHead(200, { 'Content-Type': type }); return res.end(body);
      }
      const minute = Math.floor(Date.now() / 60000);
      for (const [k, v] of buckets) if (v.minute < minute) buckets.delete(k);
      for (const [k, v] of failedAuth) if (v.minute < minute) failedAuth.delete(k);
      for (const [k, v] of captchas) if (v.expiresAt <= Date.now()) captchas.delete(k);
      const ip = req.socket.remoteAddress || 'unknown';
      const bucket = buckets.get(ip) || { minute, count: 0 };
      if (buckets.size >= 10000 && !buckets.has(ip)) throw new LicenseError('rate_limited', 429);
      buckets.set(ip, bucket);
      if (++bucket.count > rateLimit) { res.setHeader('Retry-After', '60'); throw new LicenseError('rate_limited', 429); }
      const admin = path.startsWith('/v1/admin/');
      // Captcha-gated login is the only unauthenticated admin route. The
      // challenge is short-lived, single-use, and bound to the client IP.
      if (req.method === 'GET' && path === '/v1/admin/captcha') {
        const a = 1 + randomBytes(1)[0] % 9; const b = 1 + randomBytes(1)[0] % 9;
        const id = randomBytes(18).toString('hex');
        captchas.set(id, { answer: String(a + b), expiresAt: Date.now() + 5 * 60_000, ip });
        return json(res, 200, { id, question: `${a} + ${b} = ?` });
      }
      if (admin && path !== '/v1/admin/login') {
        const auth = req.headers.authorization || '';
        if (!constantEquals(auth, 'Bearer ' + adminToken)) {
          const failed = failedAuth.get(ip) || { minute, count: 0 };
          if (failed.minute !== minute) { failed.minute = minute; failed.count = 0; }
          failed.count += 1; failedAuth.set(ip, failed);
          if (failed.count > 10) { res.setHeader('Retry-After', '60'); throw new LicenseError('rate_limited', 429); }
          throw new LicenseError('unauthorized', 401);
        }
        failedAuth.delete(ip);
      }
      // No cookie authentication or CORS. Reject browser cross-origin mutations.
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new LicenseError('origin_denied', 403);
      if (req.method === 'POST' && path === '/v1/admin/login') {
        if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new LicenseError('json_required', 415);
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 4096) throw new LicenseError('body_too_large', 413); chunks.push(chunk); }
        let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new LicenseError('invalid_json'); }
        const challenge = body && typeof body.captcha_id === 'string' ? captchas.get(body.captcha_id) : null;
        const valid = body && typeof body === 'object' && typeof body.token === 'string' && constantEquals(body.token, adminToken)
          && challenge && challenge.ip === ip && typeof body.captcha_answer === 'string' && constantEquals(body.captcha_answer.trim(), challenge.answer);
        if (body?.captcha_id) captchas.delete(body.captcha_id);
        if (!valid) {
          const failed = failedAuth.get(ip) || { minute, count: 0 };
          failed.count += 1; failedAuth.set(ip, failed);
          if (failed.count > 10) { res.setHeader('Retry-After', '60'); throw new LicenseError('rate_limited', 429); }
          throw new LicenseError('unauthorized', 401);
        }
        failedAuth.delete(ip); return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && path === '/v1/admin/licenses') return json(res, 200, { licenses: store.list(), total: store.count(), server_time: Math.floor(Date.now() / 1000) });
      if (req.method === 'GET' && path === '/v1/admin/public-key') return json(res, 200, { public_key: createPublicKey(key).export({ type: 'spki', format: 'pem' }) });
      if (req.method !== 'POST') throw new LicenseError('not_found', 404);
      if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new LicenseError('json_required', 415);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (path === '/v1/admin/licenses/bulk' ? 32768 : 8192)) throw new LicenseError('body_too_large', 413);
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new LicenseError('invalid_json'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new LicenseError('invalid_json');
      if (path === '/v1/activate') return json(res, 200, store.activate(body));
      if (path === '/v1/refresh') return json(res, 200, store.refresh(body));
      if (path === '/v1/admin/licenses') return json(res, 201, store.create(body));
      if (path === '/v1/admin/licenses/bulk') return json(res, 200, store.bulk(body));
      const bindMatch = path.match(/^\/v1\/admin\/licenses\/([a-f0-9-]{36})\/bind$/);
      if (bindMatch) return json(res, 200, store.bind(bindMatch[1], body));
      const deleteMatch = path.match(/^\/v1\/admin\/licenses\/([a-f0-9-]{36})\/delete$/);
      if (deleteMatch) return json(res, 200, store.delete(deleteMatch[1], body));
      const match = path.match(/^\/v1\/admin\/licenses\/([a-f0-9-]{36})$/);
      if (match) return json(res, 200, store.update(match[1], body));
      throw new LicenseError('not_found', 404);
    } catch (e) {
      if (!(e instanceof LicenseError)) console.error('[license] request failed:', e.name);
      if (!res.headersSent) json(res, e instanceof LicenseError ? e.status : 500, { error: e instanceof LicenseError ? e.message : 'internal_error' });
      else res.end();
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.maxConnections = 200;
  server.on('close', () => store.close());
  return server;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createLicenseServer({ dataDir: process.env.DATA_DIR || './data', privateKey: readFileSync(process.env.LICENSE_PRIVATE_KEY_PATH || './owner/license-private.pem'), adminToken: process.env.ADMIN_TOKEN, expectedPublicKey: process.env.LICENSE_PUBLIC_KEY_PATH ? readFileSync(process.env.LICENSE_PUBLIC_KEY_PATH, 'utf8') : undefined });
  server.listen(Number(process.env.PORT || 8790), process.env.HOST || '127.0.0.1', () => console.log('[license] listening on port ' + (process.env.PORT || 8790)));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
