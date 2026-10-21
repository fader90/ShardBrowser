import { createHash, randomUUID } from 'node:crypto';

const identity = proxy => createHash('sha256').update(JSON.stringify([proxy.endpoint, proxy.username || '', proxy.password || '', proxy.obfs_password || ''])).digest('hex');
export class NetworkCatalog {
  constructor(store, ErrorType) {
    this.store = store; this.db = store.db; this.Error = ErrorType;
    this.db.exec(`CREATE TABLE IF NOT EXISTS network_nodes (
      id TEXT PRIMARY KEY, value TEXT NOT NULL, fingerprint TEXT NOT NULL,
      label TEXT NOT NULL, endpoint TEXT NOT NULL, protocol TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle', latency_ms INTEGER, exit_ip TEXT, checked_at TEXT, error TEXT,
      revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS network_node_filter ON network_nodes(protocol,status,created_at DESC,id);
      CREATE INDEX IF NOT EXISTS network_node_status ON network_nodes(status,created_at DESC,id);
      CREATE INDEX IF NOT EXISTS network_node_fingerprint ON network_nodes(fingerprint);
      CREATE TABLE IF NOT EXISTS network_node_usage (
        scope TEXT NOT NULL, node_id TEXT NOT NULL REFERENCES network_nodes(id), PRIMARY KEY(scope,node_id));
      CREATE INDEX IF NOT EXISTS network_node_usage_node ON network_node_usage(node_id);`);
    if (!this.db.prepare('SELECT 1 FROM service_settings WHERE key=?').get('network_catalog_v1')) this.migrate();
  }
  raw(id) {
    const row = this.db.prepare('SELECT * FROM network_nodes WHERE id=?').get(id);
    if (!row) throw new this.Error('network_node_not_found', 404);
    return row;
  }
  proxy(id) { return JSON.parse(this.raw(id).value); }
  public(row) {
    const value = JSON.parse(row.value);
    return { id: row.id, label: row.label, endpoint: row.endpoint, protocol: row.protocol,
      username_configured: Boolean(value.username), password_configured: Boolean(value.password),
      status: row.status, latency_ms: row.latency_ms, exit_ip: row.exit_ip, checked_at: row.checked_at,
      error: row.error, revision: row.revision, updated_at: row.updated_at,
      used_by: this.db.prepare('SELECT count(*) n FROM network_node_usage WHERE node_id=?').get(row.id).n };
  }
  insert(proxy, { preserveId = false } = {}) {
    const fingerprint = identity(proxy);
    const same = this.db.prepare('SELECT * FROM network_nodes WHERE fingerprint=? LIMIT 1').get(fingerprint);
    if (same && !preserveId) return { node: this.public(same), added: false };
    let id = proxy.id || randomUUID();
    const prior = this.db.prepare('SELECT * FROM network_nodes WHERE id=?').get(id);
    if (prior?.fingerprint === fingerprint) return { node: this.public(prior), added: false };
    if (prior) id = randomUUID();
    const value = { ...proxy, id };
    const protocol = new URL(value.endpoint).protocol.replace(':', '').replace('socks5h', 'socks5');
    this.db.prepare('INSERT INTO network_nodes(id,value,fingerprint,label,endpoint,protocol,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, JSON.stringify(value), fingerprint, value.label, value.endpoint, protocol, this.store.clock(), this.store.clock());
    return { node: this.public(this.raw(id)), added: true };
  }
  assign(scope, ids) {
    this.db.prepare('DELETE FROM network_node_usage WHERE scope=?').run(scope);
    const insert = this.db.prepare('INSERT INTO network_node_usage(scope,node_id) VALUES(?,?)');
    for (const id of ids) insert.run(scope, id);
  }
  hydrate(value) {
    if (!Array.isArray(value.node_ids)) return value;
    return { ...value, proxies: value.node_ids.map(id => this.proxy(id)) };
  }
  migrate() {
    this.store.transaction(() => {
      const global = this.db.prepare('SELECT value FROM service_settings WHERE key=?').get('network');
      const entries = [{ scope: 'global', value: global.value }, ...this.db.prepare('SELECT license_id AS scope,value FROM license_network_settings').all()];
      for (const entry of entries) {
        const value = JSON.parse(entry.value);
        if (Array.isArray(value.node_ids)) { this.assign(entry.scope, value.node_ids); continue; }
        const mapping = new Map();
        for (const proxy of value.proxies || []) mapping.set(proxy.id, this.insert(proxy, { preserveId: true }).node.id);
        value.node_ids = [...mapping.values()];
        if (value.selected_proxy_id) value.selected_proxy_id = mapping.get(value.selected_proxy_id) || '';
        if (value.pre_proxy_id) value.pre_proxy_id = mapping.get(value.pre_proxy_id) || '';
        delete value.proxies;
        if (entry.scope === 'global') this.db.prepare('UPDATE service_settings SET value=? WHERE key=?').run(JSON.stringify(value), 'network');
        else this.db.prepare('UPDATE license_network_settings SET value=? WHERE license_id=?').run(JSON.stringify(value), entry.scope);
        this.assign(entry.scope, value.node_ids);
      }
      this.db.prepare('INSERT INTO service_settings(key,value,updated_at) VALUES(?,?,?)').run('network_catalog_v1', '1', this.store.clock());
    });
  }
  list(input = {}) {
    const page = Number(input.page || 1), limit = Number(input.limit || 25);
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new this.Error('invalid_value');
    const query = String(input.query || '').trim(), protocol = input.protocol || 'all', status = input.status || 'all';
    if (query.length > 120 || !['all', 'socks5', 'http', 'https', 'hysteria2'].includes(protocol)
      || !['all', 'idle', 'available', 'unavailable', 'timeout', 'error'].includes(status)) throw new this.Error('invalid_value');
    const where = [], args = [];
    if (query) { where.push("(label LIKE ? ESCAPE '\\' OR endpoint LIKE ? ESCAPE '\\')"); const pattern = '%' + query.replace(/[\\%_]/g, '\\$&') + '%'; args.push(pattern, pattern); }
    if (protocol !== 'all') { where.push('protocol=?'); args.push(protocol); }
    if (status !== 'all') { where.push('status=?'); args.push(status); }
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = this.db.prepare(`SELECT count(*) n FROM network_nodes ${clause}`).get(...args).n;
    const sort = input.sort || 'created';
    if (!['created', 'name', 'latency'].includes(sort)) throw new this.Error('invalid_value');
    const order = { created: 'created_at DESC,id', name: 'label,id', latency: 'latency_ms IS NULL,latency_ms,id' }[sort];
    const rows = this.db.prepare(`SELECT * FROM network_nodes ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit);
    const stats = this.db.prepare("SELECT count(*) total,coalesce(sum(status='available'),0) available,coalesce(sum(status='idle'),0) idle,coalesce(sum(status IN ('unavailable','timeout','error')),0) failed FROM network_nodes").get();
    return { nodes: rows.map(row => this.public(row)), total, page, limit, stats };
  }
  import(proxies) {
    if (!Array.isArray(proxies) || proxies.length < 1 || proxies.length > 1000) throw new this.Error('invalid_selection');
    const normalized = this.store.resolveNetworkProxies(proxies);
    return this.store.transaction(() => {
      let added = 0;
      const nodes = normalized.map(proxy => { const result = this.insert(proxy); if (result.added) added++; return result.node; });
      this.store.audit('network_nodes_import', String(added));
      return { added, skipped: proxies.length - added, nodes };
    });
  }
  edit(id, input) {
    const prior = this.raw(id);
    if (input.expected_revision !== prior.revision) throw new this.Error('revision_conflict', 409);
    const proxy = this.store.resolveNetworkProxies([{ ...input.proxy, id }])[0];
    const protocol = new URL(proxy.endpoint).protocol.slice(0, -1).replace('socks5h', 'socks5');
    if (protocol !== prior.protocol && this.public(prior).used_by) throw new this.Error('network_node_in_use', 409);
    const fingerprint = identity(proxy), changed = fingerprint !== prior.fingerprint;
    return this.store.transaction(() => {
      this.db.prepare(`UPDATE network_nodes SET value=?,fingerprint=?,label=?,endpoint=?,protocol=?,revision=revision+1,updated_at=?,
        status=?,latency_ms=?,exit_ip=?,checked_at=?,error=? WHERE id=?`).run(JSON.stringify(proxy), fingerprint, proxy.label, proxy.endpoint,
        new URL(proxy.endpoint).protocol.slice(0, -1).replace('socks5h', 'socks5'), this.store.clock(),
        changed ? 'idle' : prior.status, changed ? null : prior.latency_ms, changed ? null : prior.exit_ip,
        changed ? null : prior.checked_at, changed ? null : prior.error, id);
      this.store.audit('network_node_edit', id);
      return this.public(this.raw(id));
    });
  }
  delete(ids) {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || new Set(ids).size !== ids.length) throw new this.Error('invalid_selection');
    return this.store.transaction(() => {
      for (const id of ids) {
        this.raw(id);
        if (this.db.prepare('SELECT 1 FROM network_node_usage WHERE node_id=? LIMIT 1').get(id)) throw new this.Error('network_node_in_use', 409);
      }
      for (const id of ids) { this.db.prepare('DELETE FROM network_nodes WHERE id=?').run(id); this.store.audit('network_node_delete', id); }
      return { deleted: ids.length };
    });
  }
  checked(id, revision, result) {
    const update = this.db.prepare('UPDATE network_nodes SET status=?,latency_ms=?,exit_ip=?,checked_at=?,error=? WHERE id=? AND revision=?')
      .run(result.status === 'cancelled' ? 'idle' : result.status, result.latency_ms, result.exit_ip, result.checked_at, result.error, id, revision);
    return { ...result, stale: update.changes === 0 };
  }
}
