import { createServer } from 'node:http';
import { createPrivateKey, createPublicKey, randomBytes, createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LicenseStore, LicenseError, constantEquals } from './store.mjs';
import { migrateAdminData, AdminReader } from './admin-data.mjs';
import { probeProxy } from './proxy-probe.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const SERVICE_VERSION = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version;
export function createLicenseServer({ dataDir, privateKey, adminToken, clock, rateLimit = 120, expectedPublicKey, probeOptions }) {
  if (typeof adminToken !== 'string' || adminToken.length < 32 || adminToken.startsWith('replace-')) throw new Error('ADMIN_TOKEN must contain at least 32 random characters');
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 private key');
  if (expectedPublicKey && createPublicKey(key).export({ type: 'spki', format: 'pem' }).trim() !== expectedPublicKey.trim()) throw new Error('Signing key does not match shipped client public key');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const store = new LicenseStore(join(dataDir, 'licenses.sqlite'), key, clock);
  migrateAdminData(store.db);
  const reader = new AdminReader(join(dataDir, 'licenses.sqlite'));
  const buckets = new Map();
  const failedAuth = new Map();
  const captchas = new Map();
  let activeProbes = 0;
  const networkSummary = licenseId => {
    const config = store.networkSettings(licenseId);
    const main = config.proxies.find(proxy => proxy.id === config.selected_proxy_id);
    const pre = config.proxies.find(proxy => proxy.id === config.pre_proxy_id);
    return { enabled: config.enabled, inherit_global: config.inherit_global, rotation_enabled: config.rotation_enabled,
      pre_enabled: Boolean(config.pre_proxy_id), pre_label: pre?.label || '',
      label: config.rotation_enabled ? `轮循 · ${config.proxies.filter(proxy => proxy.id !== config.pre_proxy_id).length} 个节点` : main?.label || '' };
  };
  const staticFiles = new Map([
    ['/admin', ['admin/index.html', 'text/html; charset=utf-8']],
    ['/admin/', ['admin/index.html', 'text/html; charset=utf-8']],
    ['/admin/app.js', ['admin/app.js', 'text/javascript; charset=utf-8']],
    ['/admin/network.js', ['admin/network.js', 'text/javascript; charset=utf-8']],
    ['/admin/route-probe.js', ['admin/route-probe.js', 'text/javascript; charset=utf-8']],
    ['/admin/inline-network.js', ['admin/inline-network.js', 'text/javascript; charset=utf-8']],
    ['/admin/proxy-url.js', ['admin/proxy-url.js', 'text/javascript; charset=utf-8']],
    ['/admin/style.css', ['admin/style.css', 'text/css; charset=utf-8']],
    ['/admin/auth.css', ['admin/auth.css', 'text/css; charset=utf-8']],
    ['/admin/network.css', ['admin/network.css', 'text/css; charset=utf-8']],
    ['/admin/favicon.ico', ['admin/favicon.ico', 'image/x-icon']],
    ['/favicon.ico', ['admin/favicon.ico', 'image/x-icon']],
  ].map(([path, [file, type]]) => [path, { body:readFileSync(join(here, file)), type }]));
  // Version assets by content so a deployment never combines cached old JS
  // with new markup. Compress once at startup, not on each request.
  for (const [path, asset] of staticFiles) {
    asset.revision = createHash('sha256').update(asset.body).digest('hex').slice(0,16);
    if (asset.type.startsWith('text/html')) continue;
    for (const html of staticFiles.values()) if (html.type.startsWith('text/html')) {
      html.body = Buffer.from(html.body.toString().replaceAll(`"${path}"`, `"${path}?v=${asset.revision}"`));
    }
  }
  for (const asset of staticFiles.values()) {
    asset.etag = 'W/"' + createHash('sha256').update(asset.body).digest('hex') + '"';
    if (asset.type.startsWith('text/')) asset.gzip = gzipSync(asset.body);
  }
  const json = (res, status, body) => {
    if (status < 400 && res.invalidatesSummary) reader.invalidateSummary();
    res.setHeader('Server-Timing', `app;dur=${(Number(process.hrtime.bigint()-res.startedAt)/1e6).toFixed(2)}`);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body));
  };
  const server = createServer(async (req, res) => {
    const startedAt = process.hrtime.bigint();
    res.startedAt = startedAt;
    const requestId = randomBytes(8).toString('hex');
    res.setHeader('X-Request-Id', requestId);
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    res.invalidatesSummary = req.method === 'POST' && (path === '/v1/activate' || path.startsWith('/v1/admin/licenses'));
    const quickNetworkCheck = path === '/v1/network-config/check';
    const loggable = !(path === '/health' || staticFiles.has(path) || quickNetworkCheck);
    const requestedTrigger = req.headers['x-license-trigger'];
    const trigger = new Set(['activate', 'periodic', 'manual', 'recovery', 'launch']).has(requestedTrigger) ? requestedTrigger : 'unknown';
    const logRequest = aborted => {
      if (!loggable) return;
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      console.log(JSON.stringify({ event: aborted ? 'request_aborted' : 'request', request_id:requestId, method: req.method, path, status: aborted ? 499 : res.statusCode, trigger, duration_ms: Math.round(durationMs * 100) / 100 }));
    };
    res.once('finish', () => logRequest(false));
    res.once('close', () => { if (!res.writableFinished) logRequest(true); });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(), usb=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      if ((req.method === 'GET' || req.method === 'HEAD') && path === '/') { res.writeHead(302, { Location:'/admin/' }); return res.end(); }
      if (req.method === 'GET' && path === '/health') return json(res, 200, { ok: true, service: 'niuniu-license', version: SERVICE_VERSION });
      if ((req.method === 'GET' || req.method === 'HEAD') && staticFiles.has(path)) {
        const asset = staticFiles.get(path);
        const versioned = url.searchParams.get('v') === asset.revision;
        res.setHeader('Cache-Control', asset.type.startsWith('text/html') ? 'no-cache' : versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
        res.setHeader('Vary', 'Accept-Encoding'); res.setHeader('ETag', asset.etag);
        res.setHeader('Content-Type', asset.type);
        if ((req.headers['if-none-match'] || '').split(',').map(v=>v.trim()).includes(asset.etag)) { res.writeHead(304); return res.end(); }
        const gzip = asset.gzip && (req.headers['accept-encoding'] || '').split(',').some(part => { const [name,...params]=part.trim().split(';'); return name==='gzip' && !params.some(p=>/^\s*q=0(?:\.0*)?\s*$/.test(p)); });
        const body = gzip ? asset.gzip : asset.body;
        if (gzip) res.setHeader('Content-Encoding','gzip');
        res.setHeader('Content-Length',body.length);
        res.writeHead(200); return res.end(req.method === 'HEAD' ? undefined : body);
      }
      const minute = Math.floor(Date.now() / 60000);
      for (const [k, v] of buckets) if (v.minute < minute) buckets.delete(k);
      for (const [k, v] of failedAuth) if (v.minute < minute) failedAuth.delete(k);
      for (const [k, v] of captchas) if (v.expiresAt <= Date.now()) captchas.delete(k);
      const ip = req.socket.remoteAddress || 'unknown';
      const bucket = buckets.get(ip) || { minute, count: 0 };
      if (buckets.size >= 10000 && !buckets.has(ip)) throw new LicenseError('rate_limited', 429);
      buckets.set(ip, bucket);
      const maxForIp = rateLimit * (quickNetworkCheck ? 160 : 1);
      if (++bucket.count > maxForIp) { res.setHeader('Retry-After', '60'); throw new LicenseError('rate_limited', 429); }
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
      if (req.method === 'GET' && path === '/v1/admin/licenses') {
        if (url.searchParams.get('paged')==='1') {
          const page = await reader.query('page',Object.fromEntries(url.searchParams));
          page.licenses = page.licenses.map(row => ({ ...row, network: networkSummary(row.id) }));
          return json(res,200,page);
        }
        // Compatibility for older administrative clients; bounded to one page.
        return json(res,200,await reader.query('legacy'));
      }
      if (req.method==='GET' && path==='/v1/admin/summary') return json(res,200,await reader.query('summary'));
      if (req.method === 'GET' && path === '/v1/admin/network-config/licenses') {
        const query = String(url.searchParams.get('query') || '').trim();
        if ([...query].length < 3) return json(res, 200, { licenses: [] });
        return json(res, 200, await reader.query('page', { paged: '1', limit: '20', query, filter: 'all', type: 'all', sort: 'created' }));
      }
      if (req.method === 'GET' && path === '/v1/admin/network-config') return json(res, 200, store.networkSettings(url.searchParams.get('license_id') || ''));
      if (req.method === 'GET' && path === '/v1/admin/network-nodes') return json(res, 200, store.catalog.list(Object.fromEntries(url.searchParams)));
      const detail=path.match(/^\/v1\/admin\/licenses\/([a-f0-9-]{36})$/);
      if(req.method==='GET' && detail) return json(res,200,await reader.query('detail',{id:detail[1],after:url.searchParams.get('after')}));
      if (req.method === 'GET' && path === '/v1/admin/public-key') return json(res, 200, { public_key: createPublicKey(key).export({ type: 'spki', format: 'pem' }) });
      if (req.method !== 'POST') throw new LicenseError('not_found', 404);
      if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new LicenseError('json_required', 415);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (path === '/v1/admin/network-nodes' ? 8 * 1024 * 1024 : path === '/v1/admin/licenses/bulk' || path === '/v1/admin/network-config' ? 32768 : 8192)) throw new LicenseError('body_too_large', 413);
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new LicenseError('invalid_json'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new LicenseError('invalid_json');
      if (path === '/v1/activate') return json(res, 200, store.activate(body));
      if (path === '/v1/refresh') return json(res, 200, store.refresh(body));
      if (quickNetworkCheck) return json(res, 200, store.quickNetworkCheck(body));
      if (path === '/v1/admin/network-config/test' || path === '/v1/admin/network-routes/test') {
        const chain = path === '/v1/admin/network-routes/test';
        if (chain && (typeof body.selected_proxy_id !== 'string' || !body.selected_proxy_id
            || typeof body.pre_proxy_id !== 'string' || body.selected_proxy_id === body.pre_proxy_id)) {
          throw new LicenseError('invalid_network_proxy');
        }
        const storedNode = chain ? store.catalog.raw(body.selected_proxy_id) : body.node_id ? store.catalog.raw(body.node_id) : null;
        const proxy = storedNode ? JSON.parse(storedNode.value) : store.networkProbeProxy(body);
        const preNode = chain && body.pre_proxy_id ? store.catalog.raw(body.pre_proxy_id) : null;
        const preProxy = preNode ? JSON.parse(preNode.value) : undefined;
        if (preProxy && ['http:', 'https:'].includes(new URL(preProxy.endpoint).protocol)
            && new URL(proxy.endpoint).protocol === 'hysteria2:') throw new LicenseError('network_chain_requires_udp');
        if (activeProbes >= 4) throw new LicenseError('probe_busy', 429);
        const controller = new AbortController();
        const abort = () => { if (!res.writableFinished) controller.abort(); };
        res.once('close', abort); activeProbes++;
        try {
          const result = await probeProxy(proxy, { ...probeOptions, preProxy, signal: controller.signal });
          if (chain) {
            // A successful chain does not mean either node was tested individually.
            const stale = [storedNode, preNode].filter(Boolean).some(node => {
              try { return store.catalog.raw(node.id).revision !== node.revision; } catch { return true; }
            });
            return json(res, 200, { ...result, stale, selected_proxy_id: storedNode.id, pre_proxy_id: preNode?.id || '' });
          }
          return json(res, 200, storedNode ? store.catalog.checked(storedNode.id, storedNode.revision, result) : result);
        }
        finally { activeProbes--; res.removeListener('close', abort); }
      }
      if (path === '/v1/admin/network-nodes') {
        if (body.action === 'import') return json(res, 200, store.catalog.import(body.proxies));
        if (body.action === 'delete') return json(res, 200, store.catalog.delete(body.ids));
        throw new LicenseError('invalid_action');
      }
      const nodeMatch = path.match(/^\/v1\/admin\/network-nodes\/([a-zA-Z0-9-]{1,64})$/);
      if (nodeMatch) return json(res, 200, store.catalog.edit(nodeMatch[1], body));
      if (path === '/v1/admin/network-routes') {
        if (!Object.hasOwn(body, 'node_ids') && body.inherit_global !== true) throw new LicenseError('invalid_network_settings');
        return json(res, 200, store.updateNetworkSettings(body));
      }
      if (req.method === 'POST' && path === '/v1/admin/network-config') return json(res, 200, store.updateNetworkSettings(body));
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
  server.maxConnections = 10000;
  // Windows keeps SQLite files locked until the reader worker exits.
  // Complete close callbacks only after both database handles are released.
  let resourcesClosed = Promise.resolve();
  server.on('close', () => {
    resourcesClosed = reader.close().finally(() => store.close());
  });
  const closeHttp = server.close.bind(server);
  server.close = callback => closeHttp(error => {
    if (error) { callback?.(error); return; }
    resourcesClosed.then(() => callback?.(), error => {
      if (callback) callback(error);
      else console.error('[license] shutdown failed:', error.name);
    });
  });
  return server;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createLicenseServer({ dataDir: process.env.DATA_DIR || './data', privateKey: readFileSync(process.env.LICENSE_PRIVATE_KEY_PATH || './owner/license-private.pem'), adminToken: process.env.ADMIN_TOKEN, expectedPublicKey: process.env.LICENSE_PUBLIC_KEY_PATH ? readFileSync(process.env.LICENSE_PUBLIC_KEY_PATH, 'utf8') : undefined });
  server.listen(Number(process.env.PORT || 8790), process.env.HOST || '127.0.0.1', () => console.log('[license] listening on port ' + (process.env.PORT || 8790)));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
