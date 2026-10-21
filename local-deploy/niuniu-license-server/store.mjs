import { DatabaseSync } from 'node:sqlite';
import { normalizeHysteriaUrl } from './admin/proxy-url.js';
import { NetworkCatalog } from './network-catalog.mjs';
import { createCipheriv, createHash, randomBytes, randomUUID, timingSafeEqual, sign } from 'node:crypto';

export const OFFLINE_SECONDS = 7 * 86400;
export const REFRESH_SECONDS = 15 * 60;
const hash = value => createHash('sha256').update(value).digest('hex');
const norm = code => String(code || '').trim().toUpperCase();
export class LicenseError extends Error {
  constructor(code, status = 400) { super(code); this.status = status; }
}
export function constantEquals(a, b) {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}
function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new LicenseError('invalid_value');
  return value;
}
function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new LicenseError('invalid_value');
  return value.trim();
}
function nonce(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new LicenseError('invalid_nonce');
  return value;
}
export class LicenseStore {
  constructor(file, privateKey, clock = () => Math.floor(Date.now() / 1000)) {
    this.db = new DatabaseSync(file);
    this.privateKey = privateKey;
    this.clock = clock;
    this.networkPollBuckets = new Map();
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS licenses (
        id TEXT PRIMARY KEY, code_hash TEXT UNIQUE NOT NULL, hint TEXT NOT NULL,
        label TEXT NOT NULL, days INTEGER, expires_at INTEGER, max_devices INTEGER NOT NULL,
        disabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, activated_at INTEGER);
      CREATE TABLE IF NOT EXISTS activations (
        id TEXT PRIMARY KEY, license_id TEXT NOT NULL REFERENCES licenses(id),
        device_id TEXT NOT NULL, device_name TEXT NOT NULL, token_hash TEXT NOT NULL,
        unbound INTEGER NOT NULL DEFAULT 0, confirmed INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS activation_license ON activations(license_id);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL);`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS service_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
    );`);
    if (!this.db.prepare('SELECT 1 FROM service_settings WHERE key=?').get('network')) {
      this.db.prepare('INSERT INTO service_settings(key,value,updated_at) VALUES(?,?,?)')
        .run('network', JSON.stringify({ enabled: false, proxies: [], rotation: 'round_robin', rotation_enabled: false, selected_proxy_id: '', pre_proxy_id: '', geo_provider: 'ipwho.is' }), this.clock());
    }
    this.db.exec(`CREATE TABLE IF NOT EXISTS license_network_settings (
      license_id TEXT PRIMARY KEY REFERENCES licenses(id) ON DELETE CASCADE,
      value TEXT NOT NULL, updated_at INTEGER NOT NULL
    );`);
    if (!this.db.prepare('PRAGMA table_info(licenses)').all().some(c => c.name === 'revision')) {
      this.db.exec('ALTER TABLE licenses ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
    }
    if (!this.db.prepare('PRAGMA table_info(activations)').all().some(c => c.name === 'confirmed')) {
      this.db.exec('ALTER TABLE activations ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 1');
    }
    this.catalog = new NetworkCatalog(this, LicenseError);
  }
  audit(action, target) { this.db.prepare('INSERT INTO audit(at,action,target) VALUES(?,?,?)').run(this.clock(), action, target); }
  rawNetworkSettings(licenseId) {
    if (licenseId) {
      this.get(licenseId);
      const row = this.db.prepare('SELECT value FROM license_network_settings WHERE license_id=?').get(licenseId);
      if (row) return { value: this.catalog.hydrate(JSON.parse(row.value)), inherit_global: false };
    }
    return { value: this.catalog.hydrate(JSON.parse(this.db.prepare('SELECT value FROM service_settings WHERE key=?').get('network').value)), inherit_global: Boolean(licenseId) };
  }
  normalizeNetworkSettings(value) {
    const proxies = Array.isArray(value.proxies) ? value.proxies : [];
    return {
      enabled: Boolean(value.enabled),
      proxies,
      rotation_enabled: typeof value.rotation_enabled === 'boolean' ? value.rotation_enabled : ['round_robin', 'random'].includes(value.rotation),
      selected_proxy_id: Object.hasOwn(value, 'selected_proxy_id') ? value.selected_proxy_id : (proxies[0]?.id || ''),
      pre_proxy_id: proxies.some(proxy => proxy.id === value.pre_proxy_id) ? value.pre_proxy_id : '',
      geo_provider: ['ipwho.is', 'ipapi.co', 'ip-api.com'].includes(value.geo_provider) ? value.geo_provider : 'ipwho.is',
    };
  }
  networkSettings(licenseId = '') {
    const { value: raw, inherit_global } = this.rawNetworkSettings(licenseId);
    const value = this.normalizeNetworkSettings(raw);
    return {
      scope: licenseId ? 'license' : 'global', license_id: licenseId || null, inherit_global,
      revision: raw.route_revision || 0,
      enabled: value.enabled, rotation_enabled: value.rotation_enabled,
      selected_proxy_id: value.selected_proxy_id, pre_proxy_id: value.pre_proxy_id,
      geo_provider: value.geo_provider,
      proxies: value.proxies.map(({ id, label, endpoint, username, password }) => ({ id, label, endpoint,
        username_configured: Boolean(username), password_configured: Boolean(password) })),
    };
  }
  proxyUrl({ endpoint, username, password, obfs_password }) {
    const url = new URL(endpoint);
    if (url.protocol === 'hysteria2:') {
      url.username = password || username || '';
      url.password = '';
      if (obfs_password) url.searchParams.set('obfs-password', obfs_password);
    } else {
      url.username = username || '';
      url.password = password || '';
    }
    return url.toString();
  }
  signedNetworkSettings(licenseId) {
    const { value: raw } = this.rawNetworkSettings(licenseId);
    const value = this.normalizeNetworkSettings(raw);
    const byId = new Map(value.proxies.map(proxy => [proxy.id, proxy]));
    const selected = byId.get(value.selected_proxy_id);
    const candidates = value.rotation_enabled
      ? value.proxies.filter(proxy => proxy.id !== value.pre_proxy_id)
      : (selected ? [selected] : []);
    const settings = {
      enabled: value.enabled,
      rotation_enabled: value.rotation_enabled,
      proxies: candidates.map(proxy => this.proxyUrl(proxy)),
      selected_proxy: selected && selected.id !== value.pre_proxy_id ? this.proxyUrl(selected) : '',
      pre_proxy: byId.has(value.pre_proxy_id) ? this.proxyUrl(byId.get(value.pre_proxy_id)) : '',
      geo_provider: value.geo_provider,
    };
    const license = this.get(licenseId);
    settings.version = hash(JSON.stringify({ settings, revision: license.revision, disabled: license.disabled, expires_at: license.expires_at }));
    return settings;
  }
  resolveNetworkProxies(rawProxies, licenseId = '') {
    const oldValue = this.rawNetworkSettings(licenseId).value;
    const existing = this.normalizeNetworkSettings(oldValue);
    const globalProxies = licenseId ? this.normalizeNetworkSettings(this.rawNetworkSettings('').value).proxies : [];
    const oldById = new Map([...globalProxies, ...existing.proxies].map(proxy => [proxy.id, proxy]));
    for (const raw of rawProxies) if (raw?.id) {
      const prior = this.db.prepare('SELECT value FROM network_nodes WHERE id=?').get(raw.id);
      if (prior) oldById.set(raw.id, JSON.parse(prior.value));
    }
    const ids = new Set();
    return rawProxies.map(raw => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new LicenseError('invalid_network_proxy');
      const id = typeof raw.id === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(raw.id) ? raw.id : randomUUID();
      if (ids.has(id)) throw new LicenseError('invalid_network_proxy');
      ids.add(id);
      const label = String(raw.label || '').trim().slice(0, 80);
      const endpoint = String(raw.endpoint || '').trim();
      if (endpoint.length > 2048) throw new LicenseError('invalid_network_proxy');
      let parsed;
      try { parsed = new URL(endpoint); normalizeHysteriaUrl(parsed); } catch { throw new LicenseError('invalid_network_proxy'); }
      const allowedSchemes = ['socks5:', 'socks5h:', 'http:', 'https:', 'hysteria2:'];
      const allowedParams = parsed.protocol === 'hysteria2:' ? new Set(['sni', 'insecure', 'obfs', 'obfs-password']) : new Set(['sni', 'insecure']);
      const supportsParams = ['hysteria2:', 'https:'].includes(parsed.protocol);
      const badParam = supportsParams && [...parsed.searchParams.keys()].some(key => !allowedParams.has(key));
      if (!allowedSchemes.includes(parsed.protocol) || parsed.username || parsed.password
          || !parsed.hostname || !(parsed.port || ['http:', 'https:'].includes(parsed.protocol)) || !['', '/'].includes(parsed.pathname) || parsed.hash
          || (!supportsParams && parsed.search) || badParam
          || (parsed.searchParams.has('insecure') && !['0', '1', 'false', 'true'].includes(parsed.searchParams.get('insecure')))) {
        throw new LicenseError('invalid_network_proxy');
      }
      const prior = oldById.get(id);
      const username = String(raw.username || '').trim() || prior?.username || '';
      const password = String(raw.password ?? '') || prior?.password || '';
      if (username.length > 256 || password.length > 512 || /[\r\n]/.test(username + password)) throw new LicenseError('invalid_network_proxy');
      const obfs_password = parsed.searchParams.get('obfs-password') || prior?.obfs_password || '';
      if (parsed.protocol === 'hysteria2:') {
        if (!(password || username) || (parsed.searchParams.has('insecure') && !['0','1','false','true'].includes(parsed.searchParams.get('insecure')))
            || (parsed.searchParams.has('obfs') && (parsed.searchParams.get('obfs') !== 'salamander' || !obfs_password))) throw new LicenseError('invalid_network_proxy');
        parsed.searchParams.delete('obfs-password');
      }
      const storedEndpoint = `${parsed.protocol}//${parsed.host}${supportsParams ? parsed.search : ''}`;
      return { id, label: label || parsed.hostname, endpoint: storedEndpoint, username, password, ...(obfs_password ? { obfs_password } : {}) };
    });
  }
  networkProbeProxy(input) {
    if (!['global', 'license'].includes(input.scope || 'global')
        || (input.scope === 'license' && (typeof input.license_id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.license_id)))) {
      throw new LicenseError('invalid_network_settings');
    }
    return this.resolveNetworkProxies([input.proxy], input.scope === 'license' ? input.license_id : '')[0];
  }
  updateNetworkSettings(input) {
    // Older admin clients used a strategy string. Keep saved deployments and
    // clients compatible while the current editor uses an explicit switch.
    if (input && !Object.hasOwn(input, 'rotation_enabled') && ['round_robin', 'random'].includes(input.rotation)) {
      input = { ...input, rotation_enabled: true, selected_proxy_id: input.proxies?.[0]?.id || '', pre_proxy_id: '' };
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || !['global', 'license'].includes(input.scope || 'global')
        || (input.scope === 'license' && (typeof input.license_id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.license_id)))) {
      throw new LicenseError('invalid_network_settings');
    }
    const licenseId = input.scope === 'license' ? input.license_id : '';
    if (licenseId) this.get(licenseId);
    const current = this.rawNetworkSettings(licenseId);
    if (Object.hasOwn(input, 'expected_revision') && input.expected_revision !== (current.value.route_revision || 0)) throw new LicenseError('revision_conflict', 409);
    if (licenseId && input.inherit_global === true) {
      this.db.prepare('DELETE FROM license_network_settings WHERE license_id=?').run(licenseId);
      this.catalog.assign(licenseId, []);
      this.audit('network_config_inherit', licenseId);
      return { ...this.networkSettings(licenseId), updated_at: this.clock() };
    }
    const catalogSelection = Object.hasOwn(input, 'node_ids');
    if (catalogSelection) {
      if (!Array.isArray(input.node_ids) || input.node_ids.length > 20 || new Set(input.node_ids).size !== input.node_ids.length
        || input.node_ids.some(id => typeof id !== 'string')) throw new LicenseError('invalid_network_settings');
      input = { ...input, proxies: input.node_ids.map(id => this.catalog.proxy(id)) };
    }
    if (typeof input.enabled !== 'boolean'
        || typeof input.rotation_enabled !== 'boolean'
        || !Array.isArray(input.proxies) || input.proxies.length > 20
        || typeof input.selected_proxy_id !== 'string' || typeof input.pre_proxy_id !== 'string'
        || !['ipwho.is', 'ipapi.co', 'ip-api.com'].includes(input.geo_provider)) {
      throw new LicenseError('invalid_network_settings');
    }
    const proxies = this.resolveNetworkProxies(input.proxies, licenseId);
    const ids = new Set(proxies.map(proxy => proxy.id));
    const selectedProxyId = input.selected_proxy_id;
    const preProxyId = input.pre_proxy_id;
    if ((selectedProxyId && !ids.has(selectedProxyId)) || (preProxyId && !ids.has(preProxyId))
        || (selectedProxyId && selectedProxyId === preProxyId)) throw new LicenseError('invalid_network_proxy');
    if (input.enabled && (input.rotation_enabled ? proxies.filter(proxy => proxy.id !== preProxyId).length === 0 : !selectedProxyId)) {
      throw new LicenseError('network_proxy_required');
    }
    const preNode = proxies.find(proxy => proxy.id === preProxyId);
    const primaries = input.rotation_enabled ? proxies.filter(proxy => proxy.id !== preProxyId) : proxies.filter(proxy => proxy.id === selectedProxyId);
    if (input.enabled && preNode && ['http:', 'https:'].includes(new URL(preNode.endpoint).protocol)
        && primaries.some(proxy => new URL(proxy.endpoint).protocol === 'hysteria2:')) throw new LicenseError('network_chain_requires_udp');
    const value = { enabled: input.enabled, proxies, rotation_enabled: input.rotation_enabled, route_revision: (current.value.route_revision || 0) + 1,
      selected_proxy_id: selectedProxyId, pre_proxy_id: preProxyId, geo_provider: input.geo_provider };
    this.transaction(() => {
      const mapping = new Map(proxies.map(proxy => [proxy.id, catalogSelection ? proxy.id : this.catalog.insert(proxy, { preserveId: true }).node.id]));
      value.node_ids = [...mapping.values()];
      value.selected_proxy_id = mapping.get(value.selected_proxy_id) || '';
      value.pre_proxy_id = mapping.get(value.pre_proxy_id) || '';
      delete value.proxies;
      this.catalog.assign(licenseId || 'global', value.node_ids);
      if (licenseId) this.db.prepare('INSERT INTO license_network_settings(license_id,value,updated_at) VALUES(?,?,?) ON CONFLICT(license_id) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
        .run(licenseId, JSON.stringify(value), this.clock());
      else this.db.prepare('INSERT INTO service_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
        .run('network', JSON.stringify(value), this.clock());
      this.audit('network_config', licenseId || 'global');
    });
    return { ...this.networkSettings(licenseId), updated_at: this.clock() };
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  create({ label, days = 30, max_devices = 1, permanent = false }) {
    label = text(label, 120);
    max_devices = integer(max_devices, 1, 100);
    if (typeof permanent !== 'boolean') throw new LicenseError('invalid_value');
    days = permanent ? null : integer(days, 1, 36500);
    const id = randomUUID();
    const code = 'NN-' + randomBytes(20).toString('hex').toUpperCase().match(/.{1,8}/g).join('-');
    this.transaction(() => {
      this.db.prepare('INSERT INTO licenses(id,code_hash,hint,label,days,max_devices,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(id, hash(code), code.slice(0, 11) + '…' + code.slice(-4), label, days, max_devices, this.clock());
      this.audit('create', id);
    });
    return { id, code };
  }
  get(id) {
    const row = this.db.prepare('SELECT * FROM licenses WHERE id=?').get(id);
    if (!row) throw new LicenseError('not_found', 404);
    return row;
  }
  list() {
    const rows = this.db.prepare(`SELECT
      l.id,l.hint,l.label,l.days,l.expires_at,l.max_devices,l.disabled,l.created_at,l.activated_at,l.revision,
      a.id AS activation_id,a.device_id AS activation_device_id,a.device_name AS activation_device_name,
      a.created_at AS activation_created_at,a.last_seen AS activation_last_seen,
      a.unbound AS activation_unbound,a.confirmed AS activation_confirmed
      FROM (SELECT rowid AS license_order,* FROM licenses ORDER BY created_at DESC, rowid DESC LIMIT 100) AS l
      LEFT JOIN activations AS a ON a.license_id=l.id
      ORDER BY l.created_at DESC, l.license_order DESC, a.unbound, a.last_seen DESC`).all();
    const licenses = new Map();
    for (const row of rows) {
      let license = licenses.get(row.id);
      if (!license) {
        license = {
          id: row.id, hint: row.hint, label: row.label, days: row.days, expires_at: row.expires_at,
          max_devices: row.max_devices, disabled: row.disabled, created_at: row.created_at,
          activated_at: row.activated_at, revision: row.revision, activations: [],
        };
        licenses.set(row.id, license);
      }
      if (row.activation_id !== null) {
        license.activations.push({
          id: row.activation_id, device_id: row.activation_device_id, device_name: row.activation_device_name,
          created_at: row.activation_created_at, last_seen: row.activation_last_seen,
          unbound: row.activation_unbound, confirmed: row.activation_confirmed,
        });
      }
    }
    return [...licenses.values()];
  }
  count() { return this.db.prepare('SELECT count(*) AS total FROM licenses').get().total; }
  plan(row, body) {
    const next = { label: row.label, days: row.days, expires_at: row.expires_at, max_devices: row.max_devices, disabled: row.disabled };
    let skip = null;
    if (body.action === 'renew') {
      if (body.permanent === true) { next.days = null; next.expires_at = null; }
      else {
        if (!Number.isSafeInteger(body.days) || body.days === 0 || body.days < -36500 || body.days > 36500) throw new LicenseError('invalid_value');
        const days = body.days;
        if (row.days === null) skip = 'permanent_unchanged';
        else if (row.activated_at === null) {
          const remainingDays = row.days + days;
          if (remainingDays < 1) throw new LicenseError('renewal_would_expire', 409);
          next.days = integer(remainingDays, 1, 36500);
        }
        else {
          const now = this.clock();
          const baseExpiry = days > 0 ? Math.max(now, row.expires_at) : row.expires_at;
          const expiresAt = baseExpiry + days * 86400;
          if (days < 0 && expiresAt <= now) throw new LicenseError('renewal_would_expire', 409);
          next.expires_at = expiresAt;
          next.days = Math.max(1, Math.ceil((expiresAt - row.activated_at) / 86400));
        }
      }
    } else if (body.action === 'set_disabled' && typeof body.disabled === 'boolean') {
      next.disabled = Number(body.disabled);
    } else if (body.action === 'set_devices') {
      next.max_devices = integer(body.max_devices, 1, 100);
    } else if (body.action === 'edit') {
      next.label = text(body.label, 120);
      next.max_devices = integer(body.max_devices, 1, 100);
      if (body.validity === 'permanent') { next.days = null; next.expires_at = null; }
      else if (body.validity === 'days' && row.activated_at === null) { next.days = integer(body.days, 1, 36500); next.expires_at = null; }
      else if (body.validity === 'expiry' && row.activated_at !== null) {
        next.expires_at = integer(body.expires_at, 1, 253402300799);
        next.days = Math.max(1, Math.ceil((next.expires_at - row.activated_at) / 86400));
      } else if (body.validity !== 'unchanged') throw new LicenseError('invalid_value');
    } else throw new LicenseError('invalid_action');
    const bound = this.db.prepare('SELECT count(*) AS total FROM activations WHERE license_id=? AND unbound=0').get(row.id).total;
    if (next.max_devices < bound) throw new LicenseError('device_limit_below_bound', 409);
    if (!skip && Object.keys(next).every(key => next[key] === row[key])) skip = 'unchanged';
    return { id: row.id, label: row.label, revision: row.revision, activated_at: row.activated_at,
      before: { label: row.label, days: row.days, expires_at: row.expires_at, max_devices: row.max_devices, disabled: row.disabled }, after: next, skip };
  }
  apply(plan, action) {
    if (plan.skip) return;
    const n = plan.after;
    this.db.prepare('UPDATE licenses SET label=?,days=?,expires_at=?,max_devices=?,disabled=?,revision=revision+1 WHERE id=?')
      .run(n.label, n.days, n.expires_at, n.max_devices, n.disabled, plan.id);
    this.audit(action, plan.id);
  }
  checkRevision(row, expected) {
    if (expected !== undefined && (!Number.isSafeInteger(expected) || row.revision !== expected)) throw new LicenseError('revision_conflict', 409);
  }
  update(id, body) {
    return this.transaction(() => {
      const row = this.get(id);
      this.checkRevision(row, body.expected_revision);
      if (body.action === 'unbind') {
        const device = this.db.prepare('SELECT id FROM activations WHERE id=? AND license_id=? AND unbound=0').get(body.activation_id, id);
        if (!device) throw new LicenseError('not_found', 404);
        this.db.prepare('UPDATE activations SET unbound=1 WHERE id=?').run(device.id);
        this.db.prepare('UPDATE licenses SET revision=revision+1 WHERE id=?').run(id);
        this.audit('unbind', id);
      } else this.apply(this.plan(row, body), body.action);
      return { ok: true };
    });
  }
  bind(id, body) {
    return this.transaction(() => {
      const license = this.get(id);
      this.checkRevision(license, body.expected_revision);
      if (license.disabled) throw new LicenseError('license_disabled', 409);
      if (license.expires_at !== null && license.expires_at <= this.clock()) throw new LicenseError('expired', 409);
      const device = text(body.device_id, 64);
      if (!/^[a-f0-9]{64}$/.test(device)) throw new LicenseError('invalid_device');
      const name = text(body.device_name, 80);
      const existing = this.db.prepare('SELECT * FROM activations WHERE license_id=? AND device_id=? ORDER BY unbound LIMIT 1').get(id, device);
      if (existing && !existing.unbound) throw new LicenseError('device_already_bound', 409);
      const { total } = this.db.prepare('SELECT count(*) AS total FROM activations WHERE license_id=? AND unbound=0').get(id);
      if (total >= license.max_devices) throw new LicenseError('device_limit', 409);
      const now = this.clock();
      if (existing) {
        // Rebinding the same device restores the credential previously issued
        // to that installation, so it can recover with an online refresh
        // without forcing the customer to enter the activation code again.
        this.db.prepare('UPDATE activations SET device_name=?,unbound=0,confirmed=0,last_seen=? WHERE id=?')
          .run(name, now, existing.id);
      } else {
        this.db.prepare('INSERT INTO activations(id,license_id,device_id,device_name,token_hash,confirmed,created_at,last_seen) VALUES(?,?,?,?,?,?,?,?)')
          .run(randomUUID(), id, device, name, hash(randomBytes(32).toString('hex')), 0, now, now);
      }
      this.db.prepare('UPDATE licenses SET revision=revision+1 WHERE id=?').run(id);
      this.audit(existing ? 'rebind_device' : 'bind_device', id);
      return { ok: true };
    });
  }
  delete(id, body) {
    return this.transaction(() => {
      const license = this.get(id);
      this.checkRevision(license, body.expected_revision);
      if (!license.disabled) throw new LicenseError('disable_before_delete', 409);
      const { total } = this.db.prepare('SELECT count(*) AS total FROM activations WHERE license_id=? AND unbound=0').get(id);
      if (total) throw new LicenseError('unbind_before_delete', 409);
      this.db.prepare('DELETE FROM activations WHERE license_id=?').run(id);
      this.catalog.assign(id, []);
      this.db.prepare('DELETE FROM licenses WHERE id=?').run(id);
      this.audit('delete', id);
      return { ok: true };
    });
  }
  bulk(body) {
    if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 100 || new Set(body.ids).size !== body.ids.length
        || body.ids.some(id => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))) throw new LicenseError('invalid_selection');
    if (!['renew', 'set_disabled', 'set_devices'].includes(body.action)) throw new LicenseError('invalid_action');
    if (typeof body.dry_run !== 'boolean') throw new LicenseError('preview_required');
    return this.transaction(() => {
      const plans = body.ids.map(id => {
        const row = this.get(id);
        if (!body.dry_run) {
          if (!Object.hasOwn(body.expected_revisions || {}, id)) throw new LicenseError('preview_required');
          this.checkRevision(row, body.expected_revisions[id]);
        }
        return this.plan(row, body);
      });
      if (!body.dry_run) for (const plan of plans) this.apply(plan, 'bulk_' + body.action);
      return { ok: true, dry_run: body.dry_run, changed: plans.filter(p => !p.skip).length, skipped: plans.filter(p => p.skip).length, items: plans };
    });
  }
  certificate(license, activation, requestNonce, activationToken) {
    const now = this.clock();
    const status = license.disabled || activation.unbound ? 'revoked'
      : license.expires_at !== null && license.expires_at <= now ? 'expired' : 'active';
    const networkConfig = this.signedNetworkSettings(license.id);
    const claims = {
      iss: 'niuniu-license', aud: 'niuniu-desktop', sub: license.id,
      iat: now, exp: status === 'active' ? Math.min(now + OFFLINE_SECONDS, license.expires_at ?? Infinity) : now + OFFLINE_SECONDS,
      refresh_after: now + REFRESH_SECONDS, expires_at: license.expires_at,
      device_id: activation.device_id, activation_id: activation.id,
      label: license.label, status, nonce: requestNonce,
      network_config_version: networkConfig.version,
      network_config_encrypted: this.encryptNetworkSettings(networkConfig, activationToken),
    };
    const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const payload = b64({ alg: 'EdDSA', typ: 'JWT' }) + '.' + b64(claims);
    return { certificate: payload + '.' + sign(null, Buffer.from(payload), this.privateKey).toString('base64url') };
  }
  quickNetworkCheck(body) {
    const requestNonce = nonce(body.nonce);
    if (typeof body.activation_id !== 'string' || typeof body.activation_token !== 'string'
        || body.activation_token.length > 200 || typeof body.device_id !== 'string'
        || typeof body.network_config_version !== 'string' || body.network_config_version.length > 128) {
      throw new LicenseError('invalid_activation', 403);
    }
    const activation = this.db.prepare('SELECT * FROM activations WHERE id=?').get(body.activation_id);
    if (!activation || !constantEquals(hash(body.activation_token), activation.token_hash)
        || body.device_id !== activation.device_id) throw new LicenseError('invalid_activation', 403);
    const minute = Math.floor(this.clock() / 60);
    const bucket = this.networkPollBuckets.get(activation.id) || { minute, count: 0 };
    if (bucket.minute !== minute) { bucket.minute = minute; bucket.count = 0; }
    if (++bucket.count > 300) throw new LicenseError('rate_limited', 429);
    this.networkPollBuckets.set(activation.id, bucket);
    if (this.networkPollBuckets.size > 10000) {
      for (const [id, entry] of this.networkPollBuckets) if (entry.minute < minute - 1) this.networkPollBuckets.delete(id);
    }
    const license = this.get(activation.license_id);
    const network = this.signedNetworkSettings(license.id);
    if (body.network_config_version === network.version) return { updated: false, version: network.version };
    return { updated: true, version: network.version, ...this.certificate(license, activation, requestNonce, body.activation_token) };
  }
  encryptNetworkSettings(settings, activationToken) {
    const key = createHash('sha256').update('niuniu-network-config-v1:').update(activationToken).digest();
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(settings)), cipher.final()]);
    return [nonce, cipher.getAuthTag(), ciphertext].map(value => value.toString('base64url')).join('.');
  }
  activate(body) {
    const requestNonce = nonce(body.nonce);
    const device = text(body.device_id, 64);
    if (!/^[a-f0-9]{64}$/.test(device)) throw new LicenseError('invalid_device');
    const name = text(body.device_name, 80);
    const code = norm(body.code);
    if (code.length > 100) throw new LicenseError('invalid_code');
    return this.transaction(() => {
      let license = this.db.prepare('SELECT * FROM licenses WHERE code_hash=?').get(hash(code));
      if (!license || license.disabled) throw new LicenseError('invalid_or_disabled_code', 403);
      if (license.expires_at !== null && license.expires_at <= this.clock()) throw new LicenseError('expired', 403);
      let activation = this.db.prepare('SELECT * FROM activations WHERE license_id=? AND device_id=? AND unbound=0').get(license.id, device);
      if (!activation) {
        const { total } = this.db.prepare('SELECT count(*) AS total FROM activations WHERE license_id=? AND unbound=0').get(license.id);
        if (total >= license.max_devices) throw new LicenseError('device_limit', 409);
      }
      const token = randomBytes(32).toString('base64url');
      const now = this.clock();
      if (license.activated_at === null) {
        this.db.prepare('UPDATE licenses SET activated_at=?,expires_at=? WHERE id=?').run(now, license.days === null ? null : now + license.days * 86400, license.id);
        license = this.get(license.id);
      }
      if (activation) this.db.prepare('UPDATE activations SET token_hash=?,device_name=?,last_seen=? WHERE id=?').run(hash(token), name, now, activation.id);
      else {
        activation = { id: randomUUID(), device_id: device, unbound: 0 };
        this.db.prepare('INSERT INTO activations(id,license_id,device_id,device_name,token_hash,confirmed,created_at,last_seen) VALUES(?,?,?,?,?,?,?,?)')
          .run(activation.id, license.id, device, name, hash(token), 1, now, now);
      }
      if (activation && this.db.prepare('SELECT confirmed FROM activations WHERE id=?').get(activation.id)?.confirmed === 0) {
        this.db.prepare('UPDATE activations SET confirmed=1 WHERE id=?').run(activation.id);
      }
      this.db.prepare('UPDATE licenses SET revision=revision+1 WHERE id=?').run(license.id);
      this.audit('activate', license.id);
      return { ...this.certificate(license, activation, requestNonce, token), activation_token: token };
    });
  }
  refresh(body) {
    const requestNonce = nonce(body.nonce);
    if (typeof body.activation_id !== 'string' || typeof body.activation_token !== 'string' || body.activation_token.length > 200) throw new LicenseError('invalid_activation', 403);
    const activation = this.db.prepare('SELECT * FROM activations WHERE id=?').get(body.activation_id);
    if (!activation || !constantEquals(hash(body.activation_token), activation.token_hash) || body.device_id !== activation.device_id) throw new LicenseError('invalid_activation', 403);
    this.db.prepare('UPDATE activations SET last_seen=? WHERE id=?').run(this.clock(), activation.id);
    return this.certificate(this.get(activation.license_id), activation, requestNonce, body.activation_token);
  }
  close() { this.db.close(); }
}
