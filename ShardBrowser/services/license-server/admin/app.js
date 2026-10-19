let token = '';
let licenses = [];
let summary = {all:0,active:0,pending:0,expiring:0,disabled:0,devices:0};
let cursors = [null];
let hasMore = false;
let nextCursor = null;
let loadVersion = 0;
let loadController = null;
let detailVersion = 0;
let cacheVersion = 0;
let summaryVersion = 0;
let summaryPending = null;
const detailCache = new Map();
const detailPending = new Map();
let searchTimer;
const pageCache = new Map();
let total = 0;
let selected = new Set();
let filter = 'all';
let page = 1;
let detailId = null;
let detailRow = null;
let action = null;
let preview = null;
let unbindTarget = null;
let bindTarget = null;
let deleteTarget = null;
let issued = null;
let loading = false;
let networkConfig = { scope: 'global', enabled: false, proxies: [], rotation_enabled: false, selected_proxy_id: '', pre_proxy_id: '', geo_provider: 'ipwho.is' };
let activeNetworkLicenseId = '';
let networkLicenseSearchTimer;
let networkConfigLoaded = false;
const busyDialogs = new Set();
const $ = id => document.getElementById(id);
const SESSION_TOKEN_KEY = 'niuniu-license-admin-token';
const messages = {
  invalid_network_settings: '请检查出口开关、主节点、轮循和 Geo-IP 配置。',
  invalid_network_proxy: '地址需为 socks5://、socks5h://、http://、https:// 或 hysteria2:// 格式。',
  network_proxy_required: '启用软件出口前，请选择主节点或开启轮循并添加节点。',
  network_chain_requires_udp: 'Hysteria 2 主节点使用 UDP，请选择 SOCKS5 或 Hysteria 2 前置节点，或关闭前置。HTTP/HTTPS 前置仅支持 TCP。',
  origin_denied: '请求来源与服务地址不一致，请检查反向代理是否保留原始 Host。',
  unauthorized: '管理令牌不正确或已失效，请重新登录。', rate_limited: '操作过于频繁，请一分钟后重试。',
  search_too_short: '请输入至少 3 个字符进行搜索，可搜索客户、码尾号或设备。',
  invalid_value: '请检查客户备注、授权期限和设备数量。', not_found: '记录不存在，请刷新列表。', internal_error: '服务器处理失败，请稍后重试。',
  renewal_would_expire: '减期后授权将到期或已过期，请输入更小的减期天数。',
  device_limit_below_bound: '设备上限不能低于当前绑定数量，请先在详情中解绑多余设备。整个批次均未修改。',
  disable_before_delete: '请先停用授权后再删除。', unbind_before_delete: '请先解绑全部设备后再删除。',
  device_already_bound: '此设备已在当前授权中。', license_disabled: '请先恢复授权再绑定设备。', expired: '授权已到期，请先续期再绑定设备。',
  revision_conflict: '记录已被更新或设备绑定发生变化，本次未提交。请刷新后重新预览。',
  invalid_selection: '请选择 1–100 条不同的授权。', preview_required: '请先预览，再确认提交。', invalid_action: '当前操作不受支持，请刷新页面。',
};
const stateText = { active: '使用中', pending: '待激活', expired: '已到期', disabled: '已停用', expiring: '即将到期' };
function state(row, now = Date.now() / 1000) {
  if (row.disabled) return 'disabled';
  if (row.expires_at !== null && row.expires_at <= now) return 'expired';
  if (row.activated_at === null) return 'pending';
  if (row.expires_at !== null && row.expires_at <= now + 7 * 86400) return 'expiring';
  return 'active';
}
function message(text, error = false) { $('message').textContent = text; $('message').classList.toggle('error', error); }
function showWorkspace() {
  $('admin-token').value = '';
  $('login').hidden = true; $('workspace').hidden = false; $('logout').hidden = false; $('new-license').disabled = false;
  document.body.classList.remove('auth-locked');
  $('network-config-edit').disabled = true;
  void loadNetworkConfig().catch(e => message('网络出口配置读取失败：' + e.message, true))
    .finally(() => { $('network-config-edit').disabled = false; });
}
function showNetworkConfig(value) {
  networkConfigLoaded = true;
  networkConfig = value;
  if (value.scope === 'global') activeNetworkLicenseId = '';
  const summary = $('network-config-summary');
  if (value.scope === 'global') summary.textContent = `${value.enabled ? '软件出口已启用' : '软件出口已关闭'} · ${value.proxies.length} 个节点 · ${value.rotation_enabled ? '主节点顺序轮循' : '固定主节点'} · Geo-IP：${value.geo_provider}`;
}
function renderNetworkProxies(value) {
  const list = $('network-proxy-list'); list.replaceChildren();
  value.forEach((proxy, index) => {
    const card = node('section', null, 'network-proxy-row');
    const heading = node('div', null, 'network-proxy-heading');
    let scheme = '代理节点';
    try { scheme = new URL(proxy.endpoint).protocol.replace(':', '').toUpperCase(); } catch {}
    heading.append(node('strong', `${proxy.label || `代理节点 ${index + 1}`} · ${scheme}`));
    const remove = button('删除', () => { const draft = networkDraft(); draft.splice(index, 1); renderNetworkProxies(draft); }); remove.classList.add('danger-outline'); heading.append(remove); card.append(heading);
    const grid = node('div', null, 'form-grid');
    const protocolLabel = node('label'); protocolLabel.append(node('span', '协议'));
    const protocolSelect = document.createElement('select');
    for (const [key, label] of [['socks5', 'SOCKS5'], ['http', 'HTTP'], ['https', 'HTTPS'], ['hysteria2', 'Hysteria 2']]) {
      const option = document.createElement('option'); option.value = key; option.textContent = label; protocolSelect.append(option);
    }
    try { const current = new URL(proxy.endpoint).protocol.replace(':', ''); protocolSelect.value = current === 'socks5h' ? 'socks5' : current; } catch {}
    protocolSelect.dataset.networkProtocol = 'true';
    protocolLabel.append(protocolSelect); grid.append(protocolLabel);
    for (const [key, label, type, placeholder] of [['label','备注名称','text','可选名称'],['endpoint','代理地址','text','socks5://host:port、https://host:port 或 hysteria2://host:port'],['username','用户名 / Hysteria 认证','text',proxy.username_configured ? '已配置；留空保留' : 'SOCKS5 / HTTP 用户名；Hysteria 认证可填此处'],['password','密码 / Hysteria 认证','password',proxy.password_configured ? '已配置；留空保留' : '代理认证密码']]) {
      const field = document.createElement('label'); field.append(node('span',label)); const input = document.createElement('input'); input.type=type; input.value=proxy[key] || ''; input.placeholder=placeholder; input.autocomplete='off'; input.dataset.networkField=key; field.append(input); grid.append(field);
    }
    protocolSelect.addEventListener('change', () => {
      const endpoint = card.querySelector('[data-network-field="endpoint"]');
      endpoint.value = endpoint.value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, protocolSelect.value + '://');
      if (!endpoint.value) endpoint.placeholder = protocolSelect.value + '://host:port';
    });
    card.append(grid); card.dataset.networkId=proxy.id || '';
    card.dataset.usernameConfigured = String(Boolean(proxy.username_configured));
    card.dataset.passwordConfigured = String(Boolean(proxy.password_configured)); list.append(card);
  });
  refreshNodeSelectors();
}
async function loadNetworkConfig(licenseId = '') {
  const session = token;
  const value = await api('/v1/admin/network-config' + (licenseId ? '?license_id=' + encodeURIComponent(licenseId) : ''));
  if (token && token === session) showNetworkConfig(value);
  return value;
}
function networkDraft() {
  return [...$('network-proxy-list').children].map(row => Object.fromEntries([
    ['id', row.dataset.networkId || crypto.randomUUID()],
    ['username_configured', row.dataset.usernameConfigured === 'true'],
    ['password_configured', row.dataset.passwordConfigured === 'true'],
    ...[...row.querySelectorAll('[data-network-field]')].map(field => [field.dataset.networkField, field.dataset.networkField === 'password' ? field.value : field.value.trim()]),
  ]));
}
function refreshNodeSelectors(selected = $('network-selected-proxy').value, pre = $('network-pre-proxy').value) {
  const draft = networkDraft();
  for (const [id, value, placeholder] of [['network-selected-proxy', selected, '请选择固定主节点'], ['network-pre-proxy', pre, '不使用前置节点']]) {
    const select = $(id); if (!select) continue;
    const empty = document.createElement('option'); empty.value = ''; empty.textContent = placeholder;
    select.replaceChildren(empty);
    draft.forEach((proxy, index) => {
      const option = document.createElement('option'); option.value = proxy.id;
      option.textContent = proxy.label || `代理节点 ${index + 1}`;
      select.append(option);
    });
    select.value = value && draft.some(proxy => proxy.id === value) ? value : '';
  }
}
function setNetworkEditorDisabled(disabled) {
  $('network-enabled').disabled = disabled;
  $('network-rotation-enabled').disabled = disabled;
  $('network-geo-provider').disabled = disabled;
  $('network-selected-proxy').disabled = disabled || $('network-rotation-enabled').checked;
  $('network-pre-proxy-enabled').disabled = disabled;
  $('network-pre-proxy').disabled = disabled || !$('network-pre-proxy-enabled').checked;
  $('network-proxy-add').disabled = disabled;
  $('network-import-protocol').disabled = disabled;
  $('network-import-text').disabled = disabled;
  $('network-import-apply').disabled = disabled;
  $('network-proxy-list').querySelectorAll('input,select,button').forEach(field => { field.disabled = disabled; });
}
function renderNetworkEditor(value) {
  document.querySelector('.network-import').open = false;
  $('network-enabled').checked = value.enabled;
  $('network-rotation-enabled').checked = value.rotation_enabled;
  $('network-geo-provider').value = value.geo_provider;
  $('network-inherit-global').checked = value.inherit_global;
  $('network-inherit-field').hidden = value.scope !== 'license';
  $('network-inherit-global').checked = value.scope === 'license' && value.inherit_global;
  renderNetworkProxies(value.proxies.map(proxy => ({ ...proxy, password: '' })));
  refreshNodeSelectors(value.selected_proxy_id, value.pre_proxy_id);
  $('network-pre-proxy-enabled').checked = Boolean(value.pre_proxy_id);
  $('network-pre-proxy-field').hidden = !value.pre_proxy_id;
  $('network-pre-proxy').value = value.pre_proxy_id || '';
  $('network-selected-proxy').disabled = value.rotation_enabled || (value.scope === 'license' && value.inherit_global);
  $('network-pre-proxy').disabled = !value.pre_proxy_id && !value.proxies.length;
  setNetworkEditorDisabled(value.scope === 'license' && value.inherit_global);
  $('network-inherit-global').disabled = false;
}
async function searchNetworkLicenses(query) {
  const select = $('network-license-choice');
  select.replaceChildren(Object.assign(document.createElement('option'), { value: '', textContent: query.length >= 3 ? '搜索中…' : '输入至少 3 个字符' }));
  if (query.length < 3) return;
  try {
    const result = await api('/v1/admin/network-config/licenses?query=' + encodeURIComponent(query));
    select.replaceChildren(Object.assign(document.createElement('option'), { value: '', textContent: result.licenses.length ? '选择授权' : '没有匹配的授权' }));
    result.licenses.forEach(license => {
      const option = document.createElement('option'); option.value = license.id; option.textContent = `${license.label} · ${license.hint}`; select.append(option);
    });
  } catch (error) { $('network-config-error').textContent = error.message; }
}
async function openNetworkConfig(licenseId = '', licenseLabel = '') {
  const globalValue = await loadNetworkConfig();
  $('network-config-error').textContent = '';
  $('network-scope').value = 'global'; activeNetworkLicenseId = '';
  $('network-license-search-field').hidden = true; $('network-license-choice-field').hidden = true;
  $('network-license-search').value = ''; $('network-license-choice').replaceChildren(Object.assign(document.createElement('option'), { value: '', textContent: '先搜索并选择授权' }));
  renderNetworkEditor(globalValue);
  if (licenseId) {
    $('network-scope').value = 'license'; activeNetworkLicenseId = licenseId;
    $('network-license-search-field').hidden = false; $('network-license-choice-field').hidden = false;
    const option = document.createElement('option'); option.value = licenseId; option.textContent = licenseLabel; $('network-license-choice').append(option); $('network-license-choice').value = licenseId;
    renderNetworkEditor(await loadNetworkConfig(licenseId));
  }
  $('network-config-dialog').showModal();
}
$('network-config-edit').addEventListener('click', () => { void openNetworkConfig().catch(e => message('网络出口配置读取失败：' + e.message, true)); });
$('network-scope').addEventListener('change', async () => {
  const isLicense = $('network-scope').value === 'license';
  $('network-license-search-field').hidden = !isLicense; $('network-license-choice-field').hidden = !isLicense;
  $('network-inherit-field').hidden = !isLicense; $('network-inherit-global').checked = isLicense;
  activeNetworkLicenseId = '';
  if (!isLicense) { const value = await loadNetworkConfig(); renderNetworkEditor(value); }
  else setNetworkEditorDisabled(true);
});
$('network-license-search').addEventListener('input', () => {
  clearTimeout(networkLicenseSearchTimer);
  networkLicenseSearchTimer = setTimeout(() => { void searchNetworkLicenses($('network-license-search').value.trim()); }, 250);
});
$('network-license-choice').addEventListener('change', async () => {
  const id = $('network-license-choice').value;
  activeNetworkLicenseId = id;
  if (!id) { setNetworkEditorDisabled(true); return; }
  try { const value = await loadNetworkConfig(id); renderNetworkEditor(value); }
  catch (error) { $('network-config-error').textContent = error.message; }
});
$('network-inherit-global').addEventListener('change', async () => {
  if ($('network-inherit-global').checked && activeNetworkLicenseId) {
    try {
      const value = await api('/v1/admin/network-config');
      renderNetworkEditor({ ...value, scope: 'license', inherit_global: true });
    } catch (error) { $('network-config-error').textContent = error.message; }
  } else setNetworkEditorDisabled(false);
});
$('network-rotation-enabled').addEventListener('change', () => { $('network-selected-proxy').disabled = $('network-rotation-enabled').checked; });
$('network-pre-proxy-enabled').addEventListener('change', () => { $('network-pre-proxy-field').hidden = !$('network-pre-proxy-enabled').checked; $('network-pre-proxy').disabled = !$('network-pre-proxy-enabled').checked; });
$('network-proxy-list').addEventListener('input', () => refreshNodeSelectors());
$('network-proxy-add').addEventListener('click', () => {
  const rows = [...$('network-proxy-list').children];
  if (rows.length >= 20) { $('network-config-error').textContent = '最多可配置 20 条前置代理。'; return; }
  const proxies = networkDraft();
  proxies.push({ id: crypto.randomUUID(), label: '', endpoint: '', username: '', password: '' });
  renderNetworkProxies(proxies);
});
$('network-import-apply').addEventListener('click', () => {
  const draft = networkDraft();
  const protocol = $('network-import-protocol').value;
  const rows = $('network-import-text').value.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const imported = [];
  for (const rawLine of rows) {
    const [source, ...commentParts] = rawLine.split(/\s+#\s*/);
    const comment = commentParts.join(' ').trim();
    let address = source.trim(); let endpoint = address; let username = ''; let password = '';
    try {
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
        if (protocol === 'hysteria2' && address.includes('@')) endpoint = `hysteria2://${address}`;
        else if (address.includes('@')) endpoint = `${protocol}://${address}`;
        else {
          const pieces = address.split(':');
          if (pieces.length >= 4 && /^(\d+)$/.test(pieces[1])) {
            const port = pieces[1]; username = pieces[2]; password = pieces.slice(3).join(':'); endpoint = `${protocol}://${pieces[0]}:${port}`;
          } else endpoint = `${protocol}://${address}`;
        }
      }
      endpoint = endpoint.replace(/^hy2:\/\//i, 'hysteria2://');
      const parsed = new URL(endpoint);
      if (!['socks5:', 'socks5h:', 'http:', 'https:', 'hysteria2:'].includes(parsed.protocol) || !parsed.hostname) throw new Error('Invalid proxy protocol');
      let fragmentLabel = '';
      if (parsed.hash) { fragmentLabel = decodeURIComponent(parsed.hash.slice(1)); parsed.hash = ''; }
      if (parsed.username || parsed.password) {
        if (parsed.protocol === 'hysteria2:') password = decodeURIComponent(parsed.username) + (parsed.password ? ':' + decodeURIComponent(parsed.password) : '');
        else { username = decodeURIComponent(parsed.username); password = decodeURIComponent(parsed.password); }
        parsed.username = ''; parsed.password = '';
      }
      endpoint = parsed.toString();
      const label = fragmentLabel || (comment.match(/country\s*=\s*([a-z]{2})/i) || [])[1] || parsed.hostname;
      imported.push({ id: crypto.randomUUID(), label, endpoint, username, password });
    } catch { $('network-config-error').textContent = `第 ${imported.length + 1} 行节点格式有误，请检查地址和端口。`; return; }
  }
  if (!imported.length) { $('network-config-error').textContent = '没有可导入的节点。'; return; }
  if (draft.length + imported.length > 20) { $('network-config-error').textContent = '最多可配置 20 个节点。'; return; }
  const unique = [...draft];
  for (const proxy of imported) if (!unique.some(other => other.endpoint === proxy.endpoint && other.username === proxy.username)) unique.push(proxy);
  renderNetworkProxies(unique); $('network-import-text').value = '';
  $('network-config-error').textContent = '';
});
$('network-config-form').addEventListener('submit', event => {
  event.preventDefault();
  const proxies = networkDraft();
  const scope = $('network-scope').value;
  if (scope === 'license' && !activeNetworkLicenseId) { $('network-config-error').textContent = '请先搜索并选择授权。'; return; }
  const body = { scope, ...(scope === 'license' ? { license_id: activeNetworkLicenseId, inherit_global: $('network-inherit-global').checked } : {}),
    enabled: $('network-enabled').checked, rotation_enabled: $('network-rotation-enabled').checked,
    selected_proxy_id: $('network-selected-proxy').value, pre_proxy_id: $('network-pre-proxy-enabled').checked ? $('network-pre-proxy').value : '',
    geo_provider: $('network-geo-provider').value, proxies };
  submit('network-config-dialog', event.submitter, 'network-config-error', async () => {
    let saved;
    try { saved = await api('/v1/admin/network-config', body); }
    catch (e) { networkConfigLoaded = false; throw e; }
    renderNetworkEditor(saved);
    if (scope === 'global') showNetworkConfig(saved); else await loadNetworkConfig();
    $('network-config-dialog').close(); message('网络出口配置已保存；设备联网续验或下次启动浏览器时同步，运行中的浏览器需停止后重新启动。');
  });
});
function clearSessionToken() {
  try { sessionStorage.removeItem(SESSION_TOKEN_KEY); } catch {}
}
async function api(path, body, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, { once:true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 15000);
  try {
    const res = await fetch(path, { method: body === undefined ? 'GET' : 'POST', signal: controller.signal,
      headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const requestId = res.headers.get('X-Request-Id');
    let value;
    try { value = await res.json(); } catch (e) {
      if (controller.signal.aborted) throw e;
      // A response body interrupted in transit rejects with TypeError; it is
      // a transport failure even when the HTTP headers have already arrived.
      if (e instanceof TypeError) throw e;
      throw new Error(`服务返回了非 JSON 响应（HTTP ${res.status}），请检查反向代理或 CDN 返回的页面。${requestId ? ' 请求编号：' + requestId : ''}`);
    }
    if (!res.ok) { const e = new Error((messages[value.error] || `请求失败（HTTP ${res.status}），请刷新核对结果。`) + (requestId ? ' 请求编号：' + requestId : '')); e.code = value.error; throw e; }
    if (body !== undefined) {
      cacheVersion++; summaryVersion++; pageCache.clear(); detailCache.clear(); detailPending.clear(); summary.as_of = 0;
    }
    return value;
  } catch (e) {
    if (signal?.aborted) throw e;
    if (timedOut) throw new Error('请求超时。结果尚未确认，请重新读取配置或刷新列表核对，避免重复提交。');
    if (e instanceof TypeError) throw new Error('连接中断，未收到服务响应。请检查网络、反向代理或 CDN；保存结果尚未确认，请重新打开配置核对后再提交。');
    throw e;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
let captchaId = '';
async function loadCaptcha() {
  const res = await fetch('/v1/admin/captcha', { cache: 'no-store' });
  const value = await res.json();
  if (!res.ok || !value.id || !value.question) throw new Error('验证码服务暂不可用。');
  captchaId = value.id; $('captcha-question').textContent = value.question; $('captcha-answer').value = '';
}
function node(tag, text, cls) { const el = document.createElement(tag); if (text !== undefined && text !== null) el.textContent = text; if (cls) el.className = cls; return el; }
function button(label, fn, cls) {
  const el = node('button', label, cls); el.type = 'button';
  el.addEventListener('click', () => Promise.resolve().then(fn).catch(e => message(e.message || '操作失败，请稍后重试。', true)));
  return el;
}
const dateOptions = { year: 'numeric', month: '2-digit', day: '2-digit' };
const dateFormat = new Intl.DateTimeFormat('zh-CN', { ...dateOptions, hour: '2-digit', minute: '2-digit' });
const compactDateFormat = new Intl.DateTimeFormat('zh-CN', dateOptions);
const date = (value, compact = false) => value ? (compact ? compactDateFormat : dateFormat).format(new Date(value * 1000)) : '—';
function localDate(value) { const d = new Date(value * 1000); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
function badge(row) { const s = state(row); return node('span', stateText[s], 'status-pill ' + s); }
function occupied(row) { return row.activations.filter(device => !device.unbound); }
function boundCount(row) { return row.bound_count ?? occupied(row).length; }
function term(row) {
  if (row.days === null) return '永久授权';
  return row.activated_at === null ? `首次激活后 ${row.days} 天` : date(row.expires_at);
}
function setFilter(value) { filter = value; resetView(); }
function resetView() {
  selected.clear(); page = 1; cursors = [null];
  void load(false).catch(e => message(e.message,true));
}
function renderMetrics() {
  const all = summary.all;
  const counts = summary;
  for (const key of ['all','active','pending','expiring','disabled']) $('nav-' + key).textContent = counts[key];
  $('metric-total').textContent = all;
  $('metric-total-note').textContent = '全部客户授权';
  $('metric-active').textContent = counts.active; $('metric-expiring').textContent = counts.expiring;
  $('metric-devices').textContent = counts.devices;
}
async function refreshSummary() {
  if (summaryPending?.version === summaryVersion) return;
  const version = ++summaryVersion;
  summaryPending = { version };
  try {
    const stats = await api('/v1/admin/summary');
    if (version !== summaryVersion || !token) return;
    summary = stats; total = stats.all; renderMetrics();
  } catch (e) { if (version === summaryVersion && token) message('统计读取失败：' + e.message, true); }
  finally { if (summaryPending?.version === version) summaryPending = null; }
}
function render() {
  renderMetrics();
  document.querySelectorAll('[data-filter]').forEach(btn => { btn.classList.toggle('active', btn.classList.contains('nav-item') && btn.dataset.filter === filter); btn.classList.toggle('selected', btn.parentElement.classList.contains('filter-tabs') && btn.dataset.filter === filter); btn.setAttribute('aria-pressed', String(btn.dataset.filter === filter)); });
  $('registry-title').firstChild.textContent = (filter === 'all' ? '授权列表' : stateText[filter] + '授权') + ' ';
  const size = Number($('page-size').value);
  const items = licenses; const visible = licenses;
  $('count').textContent = '本页 ' + items.length;
  $('filter-summary').textContent = `已显示第 ${page} 页 · ${items.length} 条${hasMore ? ' · 还有更多' : ''}`;
  const tableRows = document.createDocumentFragment();
  for (const row of visible) {
    const tr = node('tr'); tr.classList.toggle('is-selected', selected.has(row.id));
    const check = document.createElement('input'); check.type = 'checkbox'; check.checked = selected.has(row.id); check.setAttribute('aria-label', '选择 ' + row.label);
    check.addEventListener('change', () => { if (check.checked && selected.size >= 100) { check.checked = false; message('单次最多选择 100 项。', true); return; } if (check.checked) selected.add(row.id); else selected.delete(row.id); render(); });
    const tdCheck = node('td', null, 'check-cell'); tdCheck.append(check);
    const name = node('td', null, 'name-cell'); name.append(button(row.label, () => openDetail(row.id)), node('small', row.hint));
    const status = node('td'); status.append(badge(row));
    const period = node('td', null, 'term-cell'); period.append(node('strong', term(row)), node('small', row.days === null ? '定期联网续验' : row.activated_at === null ? '尚未开始计时' : '到期后限制新启动'));
    const seats = node('td'); const seat = node('span', `${boundCount(row)} / ${row.max_devices}`, 'seat'); const bar = node('span', null, 'seat-bar'); const fill = node('span', null, 'seat-fill'); fill.style.setProperty('--fill', `${Math.min(100, boundCount(row) / row.max_devices * 100)}%`); bar.append(fill); seat.append(bar); seats.append(seat);
    const created = node('td', date(row.created_at, true));
    const controls = node('td'); const actions = node('div', null, 'row-actions'); actions.append(button('详情 / 编辑', () => openDetail(row.id)));
    actions.append(button('网络出口', () => { void openNetworkConfig(row.id, row.label + ' · ' + row.hint).catch(error => message(error.message, true)); }));
    const canBind = !row.disabled && (row.expires_at === null || row.expires_at > Date.now() / 1000) && boundCount(row) < row.max_devices;
    if (canBind) actions.append(button('绑定设备', () => openBindDialog(row)));
    actions.append(button('续期', () => openAction('renew', [row.id]))); controls.append(actions);
    tr.append(tdCheck, name, status, period, seats, created, controls); tableRows.append(tr);
  }
  $('licenses').replaceChildren(tableRows);
  $('empty').hidden = items.length > 0;
  $('select-page').checked = visible.length > 0 && visible.every(row => selected.has(row.id));
  $('select-page').indeterminate = visible.some(row => selected.has(row.id)) && !$('select-page').checked;
  $('select-page').disabled = !visible.length;
  $('select-page').onchange = () => { if ($('select-page').checked) { const ids = new Set([...selected, ...visible.map(r => r.id)]); if (ids.size > 100) { message('单次最多选择 100 项，请减少选择。', true); render(); return; } selected = ids; } else for (const r of visible) selected.delete(r.id); render(); };
  $('bulkbar').hidden = selected.size === 0; $('selected-count').textContent = `已选 ${selected.size} 项`;
  $('page-summary').textContent = items.length ? `第 ${(page - 1) * size + 1}–${((page-1)*size+items.length)} 条` : '0 条记录';
  $('page-number').textContent = `第 ${page} 页`; $('prev-page').disabled = loading || page === 1; $('next-page').disabled = loading || !hasMore;
}
async function load(refresh = true) {
  const version = ++loadVersion;
  loadController?.abort(); const controller = new AbortController(); loadController = controller;
  if (refresh) pageCache.clear();
  const query = $('search').value.trim();
  if (query && [...query].length < 3) { loading=false; $('reload').disabled=false; $('workspace').setAttribute('aria-busy','false'); render(); message(messages.search_too_short, true); return; }
  const params = new URLSearchParams({paged:'1',limit:$('page-size').value,filter,type:$('type-filter').value,sort:$('sort').value,query});
  if (cursors[page-1]) params.set('cursor',cursors[page-1]);
  const key = params.toString(); const cached = pageCache.get(key);
  loading = true; $('reload').disabled = true; $('workspace').setAttribute('aria-busy','true');
  $('prev-page').disabled = true; $('next-page').disabled = true;
  try {
    // Render the requested page as soon as it arrives; statistics can take
    // longer on a large database and must not hold up navigation.
    const value = cached && Date.now()-cached.at<30000 ? cached.value : await api('/v1/admin/licenses?'+key,undefined,controller.signal);
    if (version !== loadVersion) return;
    licenses=value.licenses;
    hasMore=value.has_more; nextCursor=value.next_cursor;
    pageCache.set(key,{at:Date.now(),value}); if(pageCache.size>10)pageCache.delete(pageCache.keys().next().value);
    const ids = new Set(licenses.map(r=>r.id)); selected = new Set([...selected].filter(id=>ids.has(id)));
    $('last-loaded').textContent = '最近刷新 ' + new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
    if (refresh || !summary.as_of || Date.now()/1000-summary.as_of>=30) void refreshSummary();
  } catch (e) { if(version===loadVersion)throw e; }
  finally {
    if(version===loadVersion){ loading=false; $('reload').disabled=false; $('workspace').setAttribute('aria-busy','false'); render(); }
  }
}
async function fetchDetail(id, more = false) {
  const version=++detailVersion;
  const existing=detailRow?.id===id ? detailRow : licenses.find(row=>row.id===id);
  const after=more ? existing?.devices_cursor || 0 : 0;
  const key = `${id}:${after}`, generation = cacheVersion;
  let cached = detailCache.get(key);
  let value;
  if (cached && Date.now()-cached.at<15000) value = cached.value;
  else {
    let pending = detailPending.get(key);
    if (!pending) {
      pending = api(`/v1/admin/licenses/${id}?after=${after}`).then(result => {
        if (cacheVersion === generation) {
          detailCache.set(key, { at:Date.now(), value:result });
          if (detailCache.size>20) detailCache.delete(detailCache.keys().next().value);
        }
        return result;
      }).finally(() => { if (detailPending.get(key) === pending) detailPending.delete(key); });
      detailPending.set(key, pending);
    }
    value = await pending;
  }
  if(version!==detailVersion || !token)return null;
  const row={ ...value.license, activations:[...value.license.activations] };
  if(more && existing)row.activations=[...existing.activations,...row.activations];
  const index=licenses.findIndex(item=>item.id===id);
  if(index>=0)licenses[index]=row;
  detailRow=row;
  return row;
}
function openDialog(id) { const dialog = $(id); if (!dialog.open) dialog.showModal(); }
function closeDialog(id) { if (busyDialogs.has(id)) return; if(id==='detail-dialog')detailVersion++; $(id).close(); }
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('cancel', event => {
  if (busyDialogs.has(dialog.id) || dialog.id === 'issued-dialog') event.preventDefault();
});
document.querySelectorAll('[data-close]').forEach(btn => btn.addEventListener('click', () => closeDialog(btn.dataset.close)));
async function submit(dialogId, btn, errorId, fn) {
  if (busyDialogs.has(dialogId)) return;
  busyDialogs.add(dialogId); btn.disabled = true; $(errorId).textContent = '';
  const fields = [...$(dialogId).querySelectorAll('input,select,textarea,button')].map(el => [el, el.disabled]);
  fields.forEach(([el]) => { el.disabled = true; });
  try { await fn(); } catch (e) { $(errorId).textContent = e.message || '连接失败，请检查网络后重试。'; }
  finally { fields.forEach(([el, disabled]) => { el.disabled = disabled; }); busyDialogs.delete(dialogId); btn.disabled = false; }
}
async function openDetail(id, more = false) {
  const row = await fetchDetail(id, more); if (!row) return;
  detailId = id;
  const summary = node('div', null, 'detail-summary'); summary.append(badge(row), node('h3', row.label), node('code', row.hint));
  const dates = node('dl', null, 'detail-dates');
  for (const [key, value] of [['授权期限', term(row)], ['创建时间', date(row.created_at)], ['首次激活', date(row.activated_at)], ['授权编号', row.id]]) { const pair = node('div'); pair.append(node('dt', key), node('dd', value)); dates.append(pair); }
  summary.append(dates); $('detail-summary').replaceChildren(summary);
  $('edit-label').value = row.label; $('edit-devices').value = row.max_devices;
  $('edit-devices').min = Math.max(1, boundCount(row));
  $('edit-device-help').textContent = `已占用 ${boundCount(row)} 个设备名额，当前上限 ${row.max_devices} 台。上限不能低于占用数量。`;
  $('edit-validity').value = 'unchanged'; $('edit-days-option').hidden = row.activated_at !== null; $('edit-expiry-option').hidden = row.activated_at === null;
  $('edit-days').value = row.days ?? 30;
  $('edit-expiry').value = localDate(row.expires_at ?? Math.floor(Date.now() / 1000) + 30 * 86400);
  syncValidity(); $('edit-error').textContent = '';
  $('single-toggle').textContent = row.disabled ? '恢复授权' : '停用授权';
  $('bound-count').textContent = `${boundCount(row)} / ${row.max_devices}`;
  $('device-more').hidden = !row.devices_has_more;
  $('device-list').replaceChildren();
  if (!row.activations.length) $('device-list').append(node('p', '暂无设备记录。可添加设备标识，目标电脑仍需用激活码完成激活。', 'muted'));
  for (const device of row.activations) {
    const card = node('div', null, 'device'); const head = node('div', null, 'device-head');
    const deviceState = device.unbound ? '已解绑' : device.confirmed ? '已绑定' : '等待设备激活';
    head.append(node('strong', device.device_name), node('span', deviceState, 'device-state'));
    if (device.unbound && boundCount(row) < row.max_devices && !row.disabled && (row.expires_at === null || row.expires_at > Date.now() / 1000)) head.append(button('重新绑定', () => openBindDialog(row, device)));
    else head.append(button('解绑', () => {
      unbindTarget = { id: row.id, revision: row.revision, activation_id: device.id };
      $('confirm-body').textContent = `确认解绑「${row.label}」下的「${device.device_name}」？解绑后可释放 1 个设备名额。`;
      $('confirm-error').textContent = ''; openDialog('confirm-dialog');
    }));
    card.append(head, node('code', device.device_id), node('small', device.confirmed ? '最近联网：' + date(device.last_seen) : '等待此设备输入激活码完成绑定')); $('device-list').append(card);
  }
  const canBind = !row.disabled && (row.expires_at === null || row.expires_at > Date.now() / 1000) && boundCount(row) < row.max_devices;
  $('bind-device-open').hidden = !canBind;
  $('delete-license-open').disabled = !row.disabled || boundCount(row) > 0;
  $('delete-license-open').textContent = boundCount(row) ? '先解绑设备后可删除' : row.disabled ? '删除授权' : '先停用授权后可删除';
  openDialog('detail-dialog');
}
async function openBindDialog(row, device) {
  if(!row.details_loaded) { row = await fetchDetail(row.id); if(!row)return; }
  if (row.disabled || row.expires_at !== null && row.expires_at <= Date.now() / 1000 || !device && boundCount(row) >= row.max_devices) {
    message('请先恢复授权或续期，再绑定设备。', true); return;
  }
  bindTarget = { id: row.id, revision: row.revision };
  $('bind-title').textContent = device ? '重新绑定设备' : '绑定设备';
  $('bind-scope').textContent = `授权：${row.label}。新设备登记后会占用一个名额，目标电脑仍需输入此授权码完成激活。`;
  $('bind-device-id').value = device?.device_id || '';
  $('bind-device-name').value = device?.device_name || '';
  const history = $('bind-device-history');
  history.replaceChildren(new Option('手动输入新设备', ''));
  for (const item of row.activations.filter(item => item.unbound)) {
    const option = new Option(`${item.device_name} · ${item.device_id.slice(0, 12)}…`, item.id);
    option.dataset.deviceId = item.device_id; option.dataset.deviceName = item.device_name;
    history.append(option);
  }
  history.value = device?.id || '';
  $('bind-error').textContent = '';
  openDialog('bind-dialog');
}
function syncValidity() {
  const value = $('edit-validity').value;
  $('edit-days-field').hidden = value !== 'days'; $('edit-days').required = value === 'days';
  $('edit-expiry-field').hidden = value !== 'expiry'; $('edit-expiry').required = value === 'expiry';
}
$('edit-validity').addEventListener('change', syncValidity);
$('edit-form').addEventListener('submit', event => {
  event.preventDefault(); const row = (detailRow?.id===detailId ? detailRow : licenses.find(r => r.id === detailId)); if (!row) return;
  const validity = $('edit-validity').value;
  const body = { action: 'edit', label: $('edit-label').value.trim(), max_devices: Number($('edit-devices').value), validity, expected_revision: row.revision };
  if (validity === 'days') body.days = Number($('edit-days').value);
  if (validity === 'expiry') body.expires_at = Math.floor(new Date($('edit-expiry').value).getTime() / 1000);
  submit('detail-dialog', event.submitter, 'edit-error', async () => {
    await api('/v1/admin/licenses/' + row.id, body); await load(); await openDetail(row.id); message('授权信息已保存，客户端下次联网续验后同步。');
  });
});
function openAction(kind, ids, disabled) {
  if (!ids.length) return;
  action = { kind, ids: [...ids], disabled }; preview = null;
  const titles = { renew: '续期授权', set_devices: '调整设备上限', set_disabled: disabled ? '停用授权' : '恢复授权' };
  $('action-title').textContent = (ids.length > 1 ? '批量' : '') + titles[kind];
  $('action-scope').textContent = `本次仅处理已选择的 ${ids.length} 份授权。`;
  $('renew-field').hidden = kind !== 'renew'; $('renew-presets').hidden = kind !== 'renew'; $('renew-days').required = kind === 'renew';
  $('bulk-devices-field').hidden = kind !== 'set_devices'; $('bulk-device-value').required = kind === 'set_devices';
  $('action-help').textContent = kind === 'renew' ? '输入正数增加授权时间，负数减少授权时间；不能减到当前时间或之前。永久授权自动跳过，已停用状态保持不变。'
    : kind === 'set_devices' ? '调整同一码最多可绑定的电脑数。若任何一份授权的已绑定设备超出新上限，整个批次都不会修改，请先解绑。'
    : disabled ? '停用后，客户端下次联网续验将禁止启动新浏览器。已打开的浏览器及资料保留，离线旧凭证最迟 7 天失效。' : '恢复后，客户可点击软件中的“立即联网续验”。到期授权仍需单独续期。';
  $('preview').hidden = true; $('action-error').textContent = ''; $('action-submit').textContent = '预览变更'; $('action-submit').disabled = false;
  $('action-submit').classList.toggle('danger', kind === 'set_disabled' && disabled);
  openDialog('action-dialog');
}
function invalidatePreview() { if (busyDialogs.has('action-dialog')) return; preview = null; $('preview').hidden = true; $('action-submit').textContent = '预览变更'; $('action-submit').disabled = false; }
for (const id of ['renew-days', 'bulk-device-value']) $(id).addEventListener('input', invalidatePreview);
$('action-form').addEventListener('submit', event => {
  event.preventDefault(); if (!action) return;
  const btn = $('action-submit');
  submit('action-dialog', btn, 'action-error', async () => {
    if (!preview) {
      const body = { ids: [...action.ids], action: action.kind, dry_run: true };
      if (action.kind === 'renew') body.days = Number($('renew-days').value);
      if (action.kind === 'set_devices') body.max_devices = Number($('bulk-device-value').value);
      if (action.kind === 'set_disabled') body.disabled = action.disabled;
      const value = await api('/v1/admin/licenses/bulk', body);
      preview = { body, value };
      $('preview-items').replaceChildren();
      for (const item of value.items) {
        const entry = node('div', null, 'preview-item'); entry.append(node('strong', item.label));
        let description;
        if (item.skip) description = item.skip === 'permanent_unchanged' ? '永久授权 · 跳过，保留永久权益' : '无需变更 · 跳过';
        else if (action.kind === 'renew') {
          const display = fields => fields.days === null ? '永久授权' : item.activated_at === null ? fields.days + ' 天（首次激活起）' : date(fields.expires_at);
          description = display(item.before) + ' → ' + display(item.after);
          if (item.after.disabled) description += ' · 仍为停用';
        } else if (action.kind === 'set_devices') description = `${item.before.max_devices} 台 → ${item.after.max_devices} 台`;
        else description = `${item.before.disabled ? '停用' : '启用'} → ${item.after.disabled ? '停用' : '启用'}`;
        entry.append(node('span', description)); $('preview-items').append(entry);
      }
      $('preview-summary').textContent = `将更新 ${value.changed} 项，跳过 ${value.skipped} 项。请核对后确认。`;
      $('preview').hidden = false; btn.textContent = value.changed ? `确认更新 ${value.changed} 项` : '全部无需变更';
    } else {
      const snapshot = preview;
      const expected_revisions = Object.fromEntries(snapshot.value.items.map(item => [item.id, item.revision]));
      let result;
      try { result = await api('/v1/admin/licenses/bulk', { ...snapshot.body, dry_run: false, expected_revisions }); }
      catch (e) {
        if (e.code === 'revision_conflict') { preview = null; $('preview').hidden = true; btn.textContent = '重新预览'; }
        throw e;
      }
      $('action-dialog').close(); selected.clear(); preview = null;
      await load(); if ($('detail-dialog').open && detailId) await openDetail(detailId);
      message(`批量操作完成：已更新 ${result.changed} 项，跳过 ${result.skipped} 项。`);
    }
  }).then(() => { if (preview?.value.changed === 0) btn.disabled = true; });
});
$('confirm-unbind').addEventListener('click', event => {
  if (!unbindTarget) return; const target = { ...unbindTarget };
  submit('confirm-dialog', event.currentTarget, 'confirm-error', async () => {
    await api('/v1/admin/licenses/' + target.id, { action: 'unbind', activation_id: target.activation_id, expected_revision: target.revision });
    $('confirm-dialog').close(); await load(); await openDetail(target.id); message('设备已解绑，名额已释放。');
  });
});
$('bind-device-open').addEventListener('click', () => {
  const row = (detailRow?.id===detailId ? detailRow : licenses.find(r => r.id === detailId)); if (row) openBindDialog(row);
});
$('bind-device-history').addEventListener('change', event => {
  const option = event.currentTarget.selectedOptions[0];
  if (!option?.value) return;
  $('bind-device-id').value = option.dataset.deviceId || '';
  $('bind-device-name').value = option.dataset.deviceName || '';
});
$('bind-form').addEventListener('submit', event => {
  event.preventDefault(); if (!bindTarget) return;
  const target = { ...bindTarget };
  const body = { device_id: $('bind-device-id').value.trim().toLowerCase(), device_name: $('bind-device-name').value.trim(), expected_revision: target.revision };
  submit('bind-dialog', event.submitter, 'bind-error', async () => {
    await api(`/v1/admin/licenses/${target.id}/bind`, body);
    $('bind-dialog').close(); await load(); if ($('detail-dialog').open) await openDetail(target.id);
    message('设备已登记名额，请在目标电脑中输入激活码完成激活。');
  });
});
$('delete-license-open').addEventListener('click', () => {
  const row = (detailRow?.id===detailId ? detailRow : licenses.find(r => r.id === detailId)); if (!row) return;
  deleteTarget = { id: row.id, revision: row.revision, label: row.label };
  $('delete-scope').textContent = `将永久删除「${row.label}」及其历史设备记录。此操作无法撤销。`;
  $('delete-confirm-label').value = ''; $('delete-error').textContent = ''; openDialog('delete-dialog');
});
$('delete-form').addEventListener('submit', event => {
  event.preventDefault(); if (!deleteTarget) return;
  const target = { ...deleteTarget };
  if ($('delete-confirm-label').value.trim() !== target.label) { $('delete-error').textContent = '输入的客户备注不匹配。'; return; }
  submit('delete-dialog', event.submitter, 'delete-error', async () => {
    await api(`/v1/admin/licenses/${target.id}/delete`, { expected_revision: target.revision });
    $('delete-dialog').close(); $('detail-dialog').close(); selected.delete(target.id); deleteTarget = null;
    await load(); message('授权及设备历史记录已删除。');
  });
});
$('single-renew').addEventListener('click', () => openAction('renew', [detailId]));
$('single-toggle').addEventListener('click', () => { const row = (detailRow?.id===detailId ? detailRow : licenses.find(r => r.id === detailId)); if (row) openAction('set_disabled', [row.id], !row.disabled); });
for (const [id, kind, disabled] of [['bulk-renew', 'renew'], ['bulk-devices', 'set_devices'], ['bulk-enable', 'set_disabled', false], ['bulk-disable', 'set_disabled', true]]) $(id).addEventListener('click', () => openAction(kind, [...selected], disabled));
$('clear-selection').addEventListener('click', () => { selected.clear(); render(); });
$('prev-page').addEventListener('click', () => { if(page<=1 || loading)return; page--; void load(false).catch(e=>message(e.message,true)); });
$('next-page').addEventListener('click', () => { if(!hasMore || loading)return; cursors[page]=nextCursor; page++; void load(false).catch(e=>message(e.message,true)); });
$('device-more').addEventListener('click', () => { void openDetail(detailId,true).catch(e=>message(e.message,true)); });
$('page-size').addEventListener('change', resetView);
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer=setTimeout(resetView,250); }); $('type-filter').addEventListener('change', resetView); $('sort').addEventListener('change', resetView);
document.querySelectorAll('[data-filter]').forEach(btn => btn.addEventListener('click', () => { if (token) setFilter(btn.dataset.filter); }));
document.querySelector('.brand').addEventListener('click', event => {
  event.preventDefault();
  if (token) { $('search').value = ''; $('type-filter').value = 'all'; setFilter('all'); }
});
$('reload').addEventListener('click', () => { detailCache.clear(); void load().then(() => message('授权列表已刷新。')).catch(e => message(e.message, true)); });
for (const id of ['help-open', 'rules-open']) $(id).addEventListener('click', () => openDialog('help-dialog'));
$('new-license').addEventListener('click', () => { $('create-error').textContent = ''; openDialog('create-dialog'); });
$('plan').addEventListener('change', () => { const custom = $('plan').value === 'custom'; $('custom-days-field').hidden = !custom; $('custom-days').required = custom; });
$('create-form').addEventListener('submit', event => {
  event.preventDefault();
  submit('create-dialog', event.submitter, 'create-error', async () => {
    const plan = $('plan').value;
    const fields = { label: $('label').value.trim(), days: plan === 'custom' ? Number($('custom-days').value) : plan === 'permanent' ? 30 : Number(plan), permanent: plan === 'permanent', max_devices: Number($('devices').value) };
    const result = await api('/v1/admin/licenses', fields); issued = { ...result, ...fields };
    $('new-code').value = result.code; $('issued-label').textContent = `${fields.label} · ${fields.permanent ? '永久授权' : fields.days + ' 天'} · 最多 ${fields.max_devices} 台电脑`;
    $('issued-message').textContent = ''; $('create-dialog').close(); openDialog('issued-dialog');
    try { await load(); } catch { message('激活码已生成，请先保存；列表暂未刷新，请稍后点击刷新。', true); }
  });
});
$('copy-code').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('new-code').value); $('issued-message').textContent = '激活码已复制。'; } catch { $('new-code').select(); $('issued-message').textContent = '请复制已选中的激活码。'; } });
function download(text, filename, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type })); const link = node('a'); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('download-code').addEventListener('click', () => { if (issued) download(`niuniu 授权信息\n客户：${issued.label}\n激活码：${issued.code}\n期限：${issued.permanent ? '永久' : issued.days + ' 天（从首次激活开始）'}\n设备上限：${issued.max_devices} 台电脑\n`, 'niuniu-license.txt'); });
$('dismiss-code').addEventListener('click', () => { $('new-code').value = ''; $('issued-label').textContent = ''; issued = null; $('issued-dialog').close(); message('授权已创建。'); });
$('export-list').addEventListener('click', () => {
  const rows = selected.size ? licenses.filter(row => selected.has(row.id)) : licenses;
  const csv = value => { const v = String(value); return '"' + (/^[=+\-@\t\r\n]/.test(v) ? "'" : '') + v.replaceAll('"', '""') + '"'; };
  const values = [['客户备注', '激活码摘要', '状态', '授权期限', '已绑定设备', '设备上限', '创建时间'], ...rows.map(row => [row.label, row.hint, stateText[state(row)], term(row), boundCount(row), row.max_devices, date(row.created_at)])];
  download('\ufeff' + values.map(row => row.map(csv).join(',')).join('\r\n'), 'niuniu-licenses.csv', 'text/csv;charset=utf-8'); message(`已导出 ${rows.length} 条本页授权摘要。完整激活码仅在创建时显示。`);
});
$('login-form').addEventListener('submit', event => {
  event.preventDefault(); const btn = event.submitter; if (btn.disabled) return;
  const candidate = $('admin-token').value.trim(); btn.disabled = true; $('login-error').textContent = '';
  fetch('/v1/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: candidate, captcha_id: captchaId, captcha_answer: $('captcha-answer').value.trim() }) })
    .then(async res => { const value = await res.json(); if (!res.ok) { const e = new Error(messages[value.error] || '登录失败，请稍后重试。'); e.code = value.error; throw e; } })
    .then(() => { token = candidate; try { sessionStorage.setItem(SESSION_TOKEN_KEY, token); } catch { throw new Error('浏览器无法保存标签页会话，请检查浏览器存储设置。'); } return load(); })
    .then(() => { showWorkspace(); message(''); })
    .catch(e => {
      token = ''; clearSessionToken(); $('login-error').textContent = e.message || '服务连接失败，请稍后重试。'; void loadCaptcha().catch(() => {});
    }).finally(() => { btn.disabled = false; });
});
$('captcha-refresh').addEventListener('click', () => { void loadCaptcha().catch(e => { $('login-error').textContent = e.message; }); });
$('logout').addEventListener('click', () => {
  if (busyDialogs.size) return;
  cacheVersion++; summaryVersion++; detailCache.clear(); detailPending.clear();
  networkConfigLoaded = false; activeNetworkLicenseId = ''; networkConfig = { scope:'global', enabled:false, proxies:[], rotation_enabled:false, selected_proxy_id:'', pre_proxy_id:'', geo_provider:'ipwho.is' };
  token = ''; clearSessionToken(); licenses = []; loadVersion++; detailVersion++; loadController?.abort(); pageCache.clear(); cursors=[null]; hasMore=false; summary={all:0,active:0,pending:0,expiring:0,disabled:0,devices:0}; total = 0; selected.clear(); detailId = null; detailRow = null; action = null; preview = null; unbindTarget = null; bindTarget = null; deleteTarget = null; issued = null; filter = 'all'; page = 1;
  document.querySelectorAll('dialog').forEach(dialog => dialog.close());
  $('new-code').value = ''; $('issued-label').textContent = ''; $('detail-summary').replaceChildren(); $('device-list').replaceChildren(); $('preview-items').replaceChildren();
  $('edit-form').reset(); $('create-form').reset(); $('custom-days-field').hidden = true;
  $('search').value = ''; $('type-filter').value = 'all'; $('sort').value = 'created';
  document.body.classList.add('auth-locked');
  $('login').hidden = false; $('workspace').hidden = true; $('logout').hidden = true; $('new-license').disabled = true; render(); message('已退出管理。'); $('admin-token').focus();
  void loadCaptcha().catch(e => { $('login-error').textContent=e.message; });
});
fetch('/health').then(res => { if (!res.ok) throw new Error(); return res.json(); }).then(value => {
  $('connection').lastChild.textContent = '服务运行正常'; $('service-version').textContent = 'v' + value.version;
}).catch(() => { $('connection').classList.add('offline'); $('connection').lastChild.textContent = '服务暂不可用'; });
try {
  token = sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
} catch { token = ''; }
if (token) {
  const savedToken = token; const btn = $('login-form').querySelector('button[type="submit"]');
  btn.disabled = true;
  load().then(() => { showWorkspace(); })
    .catch(e => {
      if (e.code === 'unauthorized') { clearSessionToken(); token = ''; void loadCaptcha().catch(() => {}); }
      $('login-error').textContent = e.code === 'unauthorized'
        ? '保存的管理令牌已失效，请重新输入。'
        : '暂时无法连接授权服务；会话令牌已保留，刷新页面可重试。';
      if (e.code !== 'unauthorized') token = savedToken;
    }).finally(() => { btn.disabled = false; });
} else {
  void loadCaptcha().catch(e => { $('captcha-question').textContent = '验证码加载失败'; $('login-error').textContent = e.message; });
}
