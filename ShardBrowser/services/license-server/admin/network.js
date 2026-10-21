import { parseProxyLines } from './proxy-url.js?v=1.4.2';
import { createRouteProbeUI } from './route-probe.js?v=1.4.2';

export function createNetworkUI({ api, node, button, message, onChanged, isLoggedIn }) {
  const $ = id => document.getElementById(id);
  let page = 1, total = 0, rows = [], selection = new Set(), listEpoch = 0, timer;
  let editorNode = null, deleteIds = [], batch = null;
  const pending = new Map();
  let route = null, pool = new Map(), pickerPage = 1, pickerTotal = 0, pickerEpoch = 0, pickerTimer;
  let routeEpoch = 0;
  const routeProbe = createRouteProbeUI({ api, node, button, isLoggedIn, getState: () => route && ({
    pool, enabled: $('network-enabled').checked, rotation: $('network-rotation-enabled').checked,
    mainId: $('network-selected-proxy').value, preEnabled: $('network-pre-proxy-enabled').checked, preId: $('network-pre-proxy').value,
  }) });
  const labels = { idle: '未验证', available: '可用', unavailable: '不可用', timeout: '超时', error: '验证失败', cancelled: '已取消', checking: '验证中' };
  const protocolName = value => value === 'hysteria2' ? 'Hysteria 2' : value.toUpperCase();
  const statusBadge = (status, error) => { const badge = node('span', labels[status] || '未验证', 'node-state'); badge.dataset.state = status; if (error) badge.title = error; return badge; };
  const safeRun = fn => () => { void Promise.resolve().then(fn).catch(error => message(error.message, true)); };
  function showLicenses() {
    $('license-page').hidden = false; $('network-page').hidden = true; $('network-nav').classList.remove('active');
    $('network-nav').removeAttribute('aria-current'); $('current-page-title').textContent = '授权管理';
    history.replaceState(null, '', '#licenses');
  }
  async function showPage() {
    if (!isLoggedIn()) return;
    $('license-page').hidden = true; $('network-page').hidden = false; $('network-nav').classList.add('active');
    $('network-nav').setAttribute('aria-current', 'page');
    document.querySelectorAll('.nav-item[data-filter]').forEach(el => el.classList.remove('active'));
    $('current-page-title').textContent = '网络配置'; history.replaceState(null, '', '#network');
    await Promise.all([loadNodes(), refreshSummary()]);
  }
  async function refreshSummary() {
    const result = await api('/v1/admin/network-config');
    if (!isLoggedIn()) return;
    const main = result.proxies.find(proxy => proxy.id === result.selected_proxy_id);
    const pre = result.proxies.find(proxy => proxy.id === result.pre_proxy_id);
    $('network-config-summary').textContent = `${result.enabled ? '已启用' : '已关闭'} · ${result.rotation_enabled ? '轮循 ' + result.proxies.filter(proxy => proxy.id !== result.pre_proxy_id).length + ' 个节点' : main?.label || '尚未选择节点'}${pre ? ' · 前置：' + pre.label : ''}`;
    return result;
  }
  function renderRows() {
    const fragment = document.createDocumentFragment();
    for (const item of rows) {
      const tr = node('tr'); tr.dataset.nodeId = item.id;
      const checkCell = node('td', null, 'check-cell'), check = document.createElement('input'); check.type = 'checkbox';
      check.checked = selection.has(item.id); check.setAttribute('aria-label', '选择节点 ' + item.label);
      check.addEventListener('change', () => { if (check.checked && selection.size >= 100) { check.checked = false; message('每批最多选择 100 个节点。', true); return; } check.checked ? selection.add(item.id) : selection.delete(item.id); renderRows(); }); checkCell.append(check);
      const name = node('td', null, 'node-name'); name.append(node('strong', item.label), node('small', item.used_by ? `${item.used_by} 条规则使用中` : '未分配'));
      const address = node('td', null, 'node-address'); address.append(node('span', protocolName(item.protocol), 'protocol-label'), node('small', item.endpoint)); address.title = item.endpoint;
      const state = node('td'); state.append(statusBadge(pending.has(item.id) ? 'checking' : item.status, item.error));
      if (item.error && !pending.has(item.id)) { const reason = node('small', item.error, 'node-error-detail'); reason.title = item.error; state.append(reason); }
      const latency = node('td', item.latency_ms === null ? '—' : item.latency_ms + ' ms', 'node-latency');
      const ip = node('td', item.exit_ip || '—', 'mono');
      const checked = node('td', item.checked_at ? new Date(item.checked_at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—', 'muted');
      const actions = node('td'), group = node('div', null, 'row-actions');
      const test = button(pending.has(item.id) ? '验证中' : '验证', () => testNodes([item.id])); test.disabled = pending.has(item.id) || Boolean(batch);
      group.append(test, button('编辑', () => openEditor(item)), button('删除', () => confirmDelete([item.id]))); actions.append(group);
      tr.append(checkCell, name, address, state, latency, ip, checked, actions); fragment.append(tr);
    }
    $('node-rows').replaceChildren(fragment); $('node-empty').hidden = rows.length > 0;
    $('node-select-page').checked = rows.length > 0 && rows.every(item => selection.has(item.id));
    $('node-select-page').indeterminate = rows.some(item => selection.has(item.id)) && !$('node-select-page').checked;
    $('node-selected-count').textContent = `已选 ${selection.size} 项`;
    $('node-test-selected').disabled = !selection.size || Boolean(batch); $('node-delete-selected').disabled = !selection.size;
    $('node-test-page').disabled = !rows.length || Boolean(batch); $('node-test-cancel').hidden = !batch;
    const size = Number($('node-page-size').value);
    $('node-page-summary').textContent = total ? `共 ${total.toLocaleString()} 条 · 第 ${(page - 1) * size + 1}–${(page - 1) * size + rows.length} 条` : '0 条记录';
    $('node-page-number').textContent = `${page} / ${Math.max(1, Math.ceil(total / size))}`;
    $('node-prev').disabled = page === 1; $('node-next').disabled = page * size >= total;
  }
  async function loadNodes() {
    const epoch = ++listEpoch;
    const params = new URLSearchParams({ page, limit: $('node-page-size').value, query: $('node-search').value.trim(), protocol: $('node-protocol').value, status: $('node-status').value, sort: $('node-sort').value });
    const value = await api('/v1/admin/network-nodes?' + params);
    if (epoch !== listEpoch || !isLoggedIn()) return;
    if (page > 1 && !value.nodes.length) { page--; return loadNodes(); }
    rows = value.nodes; total = value.total;
    $('node-count').textContent = value.stats.total.toLocaleString(); $('nav-nodes').textContent = value.stats.total.toLocaleString();
    for (const key of ['total', 'available', 'idle', 'failed']) $('node-stat-' + key).textContent = value.stats[key].toLocaleString();
    renderRows();
  }
  async function changed() { await Promise.all([loadNodes(), refreshSummary(), onChanged()]); }
  function openEditor(item = null) {
    editorNode = item; $('node-editor-form').reset(); $('node-editor-error').textContent = '';
    $('node-editor-title').textContent = item ? '编辑节点' : '添加节点'; $('node-save').textContent = item ? '保存修改' : '添加到节点库';
    for (const key of ['label', 'endpoint']) $('node-' + key).value = item?.[key] || '';
    for (const key of ['username', 'password']) $('node-' + key).placeholder = item?.[key + '_configured'] ? '已配置；留空保留' : '';
    $('node-editor').showModal();
  }
  async function submitForm(event, errorId, fn) {
    event.preventDefault(); const form = event.target, controls = [...form.elements].map(el => [el, el.disabled]);
    controls.forEach(([el]) => { el.disabled = true; }); $(errorId).textContent = '';
    try { await fn(); } catch (error) { $(errorId).textContent = error.message; }
    finally { controls.forEach(([el, disabled]) => { el.disabled = disabled; }); }
  }
  $('node-editor-form').addEventListener('submit', event => {
    event.preventDefault();
    const original = editorNode;
    const endpoint = $('node-endpoint').value.trim(); let parsed;
    try { parsed = parseProxyLines(endpoint).nodes[0]; } catch (error) { $('node-editor-error').textContent = error.message; return; }
    const proxy = { ...parsed, label: $('node-label').value.trim() || parsed.label,
      username: $('node-username').value.trim() || parsed.username, password: $('node-password').value || parsed.password };
    void submitForm(event, 'node-editor-error', async () => {
      if (original) await api('/v1/admin/network-nodes/' + original.id, { expected_revision: original.revision, proxy });
      else await api('/v1/admin/network-nodes', { action: 'import', proxies: [proxy] });
      $('node-editor').close(); $('node-password').value = ''; $('node-username').value = ''; page = 1;
      await changed(); message(original ? '节点已更新。' : '节点已添加，可在出口规则中选择。');
    });
  });
  $('node-import-form').addEventListener('submit', event => {
    event.preventDefault(); let parsed;
    try { parsed = parseProxyLines($('network-import-text').value, $('network-import-protocol').value); }
    catch (error) { $('node-import-error').textContent = error.message; return; }
    void submitForm(event, 'node-import-error', async () => {
      const result = await api('/v1/admin/network-nodes', { action: 'import', proxies: parsed.nodes });
      $('node-import-dialog').close(); $('network-import-text').value = ''; page = 1;
      await changed(); message(`已添加 ${result.added} 个节点，跳过 ${result.skipped} 个重复节点。${parsed.ignored.length ? '未采用客户端调优参数：' + parsed.ignored.join('、') + '。' : ''}`);
    });
  });
  function confirmDelete(ids) {
    deleteIds = [...ids]; $('node-delete-error').textContent = '';
    $('node-delete-description').textContent = `确认删除所选 ${deleteIds.length} 个节点？此操作会移除节点及其验证记录。`;
    $('node-delete-dialog').showModal();
  }
  $('node-delete-form').addEventListener('submit', event => { void submitForm(event, 'node-delete-error', async () => {
    await api('/v1/admin/network-nodes', { action: 'delete', ids: deleteIds });
    deleteIds.forEach(id => selection.delete(id)); $('node-delete-dialog').close(); await changed(); message('所选节点已删除。');
  }); });
  async function testNodes(ids) {
    if (batch) return;
    const current = { cancelled: false, done: 0, available: 0 }; batch = current; let next = 0;
    const update = () => { $('node-operation-status').textContent = `${current.cancelled ? '验证已停止' : '验证进度'} ${current.done}/${ids.length} · 可用 ${current.available} 个`; renderRows(); };
    update();
    await Promise.all(Array.from({ length: Math.min(3, ids.length) }, async () => {
      while (next < ids.length && !current.cancelled) {
        const id = ids[next++], controller = new AbortController(); pending.set(id, controller); update();
        try {
          const result = await api('/v1/admin/network-config/test', { node_id: id }, controller.signal);
          if (result.status === 'available' && !result.stale) current.available++;
          const item = rows.find(item => item.id === id); if (item && !result.stale) Object.assign(item, result);
        } catch (error) { if (!controller.signal.aborted) { const item = rows.find(item => item.id === id); if (item) Object.assign(item, { status: 'error', error: error.message }); } }
        finally { pending.delete(id); current.done++; if (isLoggedIn()) update(); }
      }
    }));
    if (batch === current) batch = null;
    if (isLoggedIn()) await loadNodes();
  }
  function cancelTests() { if (batch) batch.cancelled = true; for (const controller of pending.values()) controller.abort(); }
  function routeDisabled() { return route?.scope === 'license' && $('network-inherit-global').checked; }
  function renderPool() {
    const inherited = routeDisabled(); $('route-edit-fields').querySelectorAll('input,select').forEach(el => { el.disabled = inherited; });
    $('route-picker').hidden = inherited;
    const selected = $('network-selected-proxy').options.length ? $('network-selected-proxy').value : route?.selected_proxy_id || '';
    const pre = $('network-pre-proxy').options.length ? $('network-pre-proxy').value : route?.pre_proxy_id || '';
    for (const [id, value] of [['network-selected-proxy', selected], ['network-pre-proxy', pre]]) {
      const select = $(id); select.replaceChildren(Object.assign(document.createElement('option'), { value: '', textContent: '请选择节点' }));
      for (const item of pool.values()) select.append(Object.assign(document.createElement('option'), { value: item.id, textContent: item.label }));
      select.value = pool.has(value) ? value : '';
    }
    $('network-selected-proxy').disabled = inherited || $('network-rotation-enabled').checked;
    $('network-pre-proxy-field').hidden = !$('network-pre-proxy-enabled').checked;
    $('route-pool-count').textContent = `${pool.size} / 20`;
    const fragment = document.createDocumentFragment();
    for (const item of pool.values()) {
      const row = node('div', null, 'route-selected-row'); row.append(node('strong', item.label), node('small', item.endpoint));
      if (!inherited) row.append(button('移除', () => { pool.delete(item.id); renderPool(); void loadPicker().catch(error => message(error.message, true)); }));
      fragment.append(row);
    }
    if (!pool.size) fragment.append(node('p', '尚未选择节点，从下方节点库添加。', 'muted'));
    $('route-selected-nodes').replaceChildren(fragment);
    routeProbe.render();
  }
  async function loadPicker() {
    if (!route || !$('network-config-dialog').open || routeDisabled()) return;
    const epoch = ++pickerEpoch, opening = routeEpoch;
    const params = new URLSearchParams({ page: pickerPage, limit: '10', query: $('route-node-search').value.trim(), protocol: $('route-node-protocol').value, status: $('route-node-status').value });
    const result = await api('/v1/admin/network-nodes?' + params);
    if (epoch !== pickerEpoch || opening !== routeEpoch || !isLoggedIn()) return;
    pickerTotal = result.total; const fragment = document.createDocumentFragment();
    for (const item of result.nodes) {
      const row = node('div', null, 'route-result-row'), title = node('div'); title.append(node('strong', item.label), node('small', item.endpoint));
      row.append(title, statusBadge(item.status));
      const add = button(pool.has(item.id) ? '已选择' : '选择', () => { pool.set(item.id, item); if (!$('network-selected-proxy').value && !route.selected_proxy_id) { route.selected_proxy_id = item.id; $('network-selected-proxy').replaceChildren(); } renderPool(); void loadPicker().catch(error => message(error.message, true)); });
      add.disabled = pool.has(item.id) || pool.size >= 20; row.append(add); fragment.append(row);
    }
    if (!result.nodes.length) fragment.append(node('p', '没有匹配的已保存节点，请调整筛选或先到网络配置添加节点。', 'muted'));
    $('route-node-results').replaceChildren(fragment);
    $('route-picker-summary').textContent = `共 ${pickerTotal} 个可选节点 · 第 ${pickerPage} 页`;
    $('route-picker-prev').disabled = pickerPage === 1; $('route-picker-next').disabled = pickerPage * 10 >= pickerTotal;
  }
  async function openRoute(licenseId = '', label = '') {
    const epoch = ++routeEpoch;
    const value = await api('/v1/admin/network-config' + (licenseId ? '?license_id=' + encodeURIComponent(licenseId) : ''));
    if (epoch !== routeEpoch || !isLoggedIn()) return;
    routeProbe.reset(); route = value; pool = new Map(value.proxies.map(item => [item.id, item]));
    $('network-config-heading').textContent = licenseId ? '客户出口配置' : '全局默认出口';
    $('network-route-customer').textContent = label || '未单独配置的客户继承此规则';
    $('network-inherit-field').hidden = !licenseId; $('network-inherit-global').checked = Boolean(licenseId && value.inherit_global);
    $('network-enabled').checked = value.enabled; $('network-rotation-enabled').checked = value.rotation_enabled;
    $('network-pre-proxy-enabled').checked = Boolean(value.pre_proxy_id); $('network-geo-provider').value = value.geo_provider;
    $('network-selected-proxy').replaceChildren(); $('network-pre-proxy').replaceChildren();
    $('network-config-error').textContent = ''; $('route-node-search').value = ''; $('route-node-protocol').value = 'all'; $('route-node-status').value = 'all'; pickerPage = 1;
    renderPool(); $('network-config-dialog').showModal(); await loadPicker();
  }
  $('network-config-form').addEventListener('submit', event => {
    if ($('network-pre-proxy-enabled').checked && !$('network-pre-proxy').value && !routeDisabled()) {
      event.preventDefault(); $('network-config-error').textContent = '已开启前置节点，请先选择具体节点。'; return;
    }
    const current = route;
    const body = { scope: current.scope, license_id: current.license_id, expected_revision: current.revision,
      inherit_global: $('network-inherit-global').checked && current.scope === 'license', enabled: $('network-enabled').checked,
      rotation_enabled: $('network-rotation-enabled').checked, selected_proxy_id: $('network-selected-proxy').value,
      pre_proxy_id: $('network-pre-proxy-enabled').checked ? $('network-pre-proxy').value : '', geo_provider: $('network-geo-provider').value, node_ids: [...pool.keys()] };
    void submitForm(event, 'network-config-error', async () => {
      await api('/v1/admin/network-routes', body); $('network-config-dialog').close();
      await changed(); message('出口规则已保存，客户端联网同步后生效；已运行的浏览器需重启。');
    });
  });
  $('network-config-dialog').addEventListener('close', () => { routeProbe.reset(); routeEpoch++; pickerEpoch++; route = null; pool.clear(); $('route-selected-nodes').replaceChildren(); $('route-node-results').replaceChildren(); });
  for (const id of ['network-rotation-enabled', 'network-pre-proxy-enabled']) $(id).addEventListener('change', renderPool);
  for (const id of ['network-enabled', 'network-selected-proxy', 'network-pre-proxy']) $(id).addEventListener('change', () => routeProbe.render());
  $('network-inherit-global').addEventListener('change', safeRun(async () => {
    if ($('network-inherit-global').checked) {
      const opening = routeEpoch, value = await api('/v1/admin/network-config');
      if (opening !== routeEpoch || !route) return;
      pool = new Map(value.proxies.map(item => [item.id, item]));
      route.selected_proxy_id = value.selected_proxy_id; route.pre_proxy_id = value.pre_proxy_id;
      $('network-enabled').checked = value.enabled; $('network-rotation-enabled').checked = value.rotation_enabled;
      $('network-pre-proxy-enabled').checked = Boolean(value.pre_proxy_id); $('network-geo-provider').value = value.geo_provider;
      $('network-selected-proxy').replaceChildren(); $('network-pre-proxy').replaceChildren();
    }
    renderPool(); await loadPicker();
  }));
  for (const id of ['route-node-protocol', 'route-node-status']) $(id).addEventListener('change', safeRun(() => { pickerPage = 1; return loadPicker(); }));
  $('route-node-search').addEventListener('input', () => { clearTimeout(pickerTimer); pickerTimer = setTimeout(safeRun(() => { pickerPage = 1; return loadPicker(); }), 220); });
  $('route-picker-prev').addEventListener('click', safeRun(() => { if (pickerPage > 1) pickerPage--; return loadPicker(); }));
  $('route-picker-next').addEventListener('click', safeRun(() => { if (pickerPage * 10 < pickerTotal) pickerPage++; return loadPicker(); }));
  $('network-config-edit').addEventListener('click', safeRun(() => openRoute())); $('network-nav').addEventListener('click', safeRun(showPage));
  $('node-add').addEventListener('click', () => openEditor());
  $('node-import-open').addEventListener('click', () => { $('node-import-error').textContent = ''; $('node-import-dialog').showModal(); });
  $('node-reload').addEventListener('click', safeRun(loadNodes));
  for (const id of ['node-protocol', 'node-status', 'node-sort', 'node-page-size']) $(id).addEventListener('change', safeRun(() => { page = 1; selection.clear(); return loadNodes(); }));
  $('node-search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(safeRun(() => { page = 1; selection.clear(); return loadNodes(); }), 220); });
  $('node-prev').addEventListener('click', safeRun(() => { if (page > 1) page--; return loadNodes(); }));
  $('node-next').addEventListener('click', safeRun(() => { if (page * Number($('node-page-size').value) < total) page++; return loadNodes(); }));
  $('node-select-page').addEventListener('change', () => { for (const item of rows) if ($('node-select-page').checked && selection.size < 100) selection.add(item.id); else if (!$('node-select-page').checked) selection.delete(item.id); renderRows(); });
  $('node-clear').addEventListener('click', () => { selection.clear(); renderRows(); });
  $('node-delete-selected').addEventListener('click', () => confirmDelete(selection));
  $('node-test-selected').addEventListener('click', safeRun(() => testNodes([...selection]))); $('node-test-page').addEventListener('click', safeRun(() => testNodes(rows.map(item => item.id))));
  $('node-test-cancel').addEventListener('click', cancelTests);
  document.querySelectorAll('[data-node-state]').forEach(el => el.addEventListener('click', safeRun(() => { $('node-status').value = el.dataset.nodeState; page = 1; return loadNodes(); })));
  for (const id of ['node-editor', 'node-import-dialog', 'node-delete-dialog', 'network-config-dialog']) {
    $(id).addEventListener('cancel', event => { if ($(id).querySelector('button[type="submit"]')?.disabled) event.preventDefault(); });
  }
  return { openRoute, refreshSummary, showPage, showLicenses, reset() {
    routeProbe.reset(); listEpoch++; pickerEpoch++; routeEpoch++; cancelTests(); selection.clear(); rows = []; pool.clear(); route = null;
    $('node-editor-form').reset(); $('node-import-form').reset(); $('node-rows').replaceChildren(); showLicenses();
  } };
}
