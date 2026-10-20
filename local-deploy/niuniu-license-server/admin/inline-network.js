// Quick customer controls use the same saved-node rules as the advanced editor.
export function createInlineNetworkUI({ api, node, button, message, onChanged, isLoggedIn }) {
  const busy = new Set();
  let session = 0, current = null, searchTimer;
  const panel = node('section', null, 'inline-node-picker');
  panel.id = 'inline-node-picker'; panel.popover = 'auto';
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-labelledby', 'inline-node-title');
  document.body.append(panel);

  function close(restoreFocus = false) {
    const old = current; current = null; clearTimeout(searchTimer);
    if (panel.matches(':popover-open')) panel.hidePopover();
    old?.trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && old?.trigger.isConnected) old.trigger.focus();
  }
  panel.addEventListener('beforetoggle', event => {
    if (event.newState === 'closed' && current) {
      current.trigger.setAttribute('aria-expanded', 'false'); current = null; clearTimeout(searchTimer);
    }
  });
  function lock(id, value) {
    value ? busy.add(id) : busy.delete(id);
    for (const row of document.querySelectorAll('#licenses tr')) if (row.dataset.licenseId === id) {
      row.querySelectorAll('[data-inline-network]').forEach(el => { el.disabled = value; });
      row.querySelector('.license-network-state')?.setAttribute('aria-busy', String(value));
    }
  }
  const read = id => api('/v1/admin/network-config?license_id=' + encodeURIComponent(id));
  const body = config => ({ scope: 'license', license_id: config.license_id, expected_revision: config.revision,
    inherit_global: false, enabled: config.enabled, rotation_enabled: config.rotation_enabled,
    selected_proxy_id: config.selected_proxy_id, pre_proxy_id: config.pre_proxy_id,
    geo_provider: config.geo_provider, node_ids: config.proxies.map(item => item.id) });
  async function save(row, config, changes, picker = null) {
    const generation = session;
    if (!isLoggedIn()) return;
    if (picker) { picker.saving = true; panel.querySelectorAll('button,input,select').forEach(el => { el.disabled = true; }); }
    let saved = false;
    try {
      await api('/v1/admin/network-routes', { ...body(config), ...changes }); saved = true;
      if (generation === session && isLoggedIn()) {
        if (picker && picker === current) close(true);
        message('客户出口已保存，客户端联网同步后生效；已运行的浏览器需重启。');
      }
    } catch (error) {
      if (generation === session && isLoggedIn()) {
        message(error.message, true);
        if (picker && picker === current) { picker.error.textContent = error.message + ' 请关闭后重新选择，以核对最新配置。'; picker.invalid = true; }
      }
    } finally {
      if (generation === session) {
        // Also reread after response loss: a write may have committed already.
        if (isLoggedIn()) await onChanged().catch(error => message('列表刷新失败：' + error.message, true));
        lock(row.id, false);
        if (!saved && picker === current) close();
      }
    }
  }
  async function toggle(row, trigger) {
    if (busy.has(row.id)) return;
    close(); lock(row.id, true); const generation = session;
    try {
      const config = await read(row.id);
      if (generation !== session || !isLoggedIn()) return;
      const enabled = !config.enabled;
      const hasMain = config.rotation_enabled ? config.proxies.some(item => item.id !== config.pre_proxy_id) : Boolean(config.selected_proxy_id);
      if (enabled && !hasMain) {
        lock(row.id, false);
        await openPicker(row, trigger, true, config); return;
      }
      await save(row, config, { enabled });
    } catch (error) { if (generation === session) message(error.message, true); }
    finally { if (generation === session) lock(row.id, false); }
  }
  function select(options, label) {
    const el = node('select'); el.setAttribute('aria-label', label);
    for (const [value, text] of options) el.append(Object.assign(node('option', text), { value }));
    return el;
  }
  function position(trigger) {
    const rect = trigger.getBoundingClientRect(), gap = 8;
    const width = Math.min(420, window.innerWidth - gap * 2);
    const height = Math.min(510, window.innerHeight - gap * 2);
    panel.style.width = width + 'px'; panel.style.maxHeight = height + 'px';
    panel.style.left = Math.max(gap, Math.min(rect.left, window.innerWidth - width - gap)) + 'px';
    panel.style.top = Math.max(gap, Math.min(rect.bottom + gap, window.innerHeight - height - gap)) + 'px';
  }
  async function results(picker) {
    if (!picker.config || picker.saving || current !== picker) return;
    const version = ++picker.version; picker.error.textContent = '';
    picker.results.setAttribute('aria-busy', 'true');
    picker.results.replaceChildren(node('p', '正在读取节点…', 'muted'));
    picker.prev.disabled = true; picker.next.disabled = true;
    try {
      const params = new URLSearchParams({ page: picker.page, limit: '8', query: picker.search.value.trim(), protocol: picker.protocol.value, status: picker.status.value });
      const result = await api('/v1/admin/network-nodes?' + params);
      if (current !== picker || picker.saving || version !== picker.version || !isLoggedIn()) return;
      const fragment = document.createDocumentFragment();
      for (const item of result.nodes) {
        const title = node('span', null, 'inline-node-description');
        title.append(node('strong', item.label), node('small', item.endpoint));
        const choice = button('', async () => {
          if (busy.has(picker.row.id) || picker.invalid || current !== picker) return;
          if (item.id === picker.config.pre_proxy_id) { picker.error.textContent = '该节点正用作前置，请选择其他主节点，或在高级配置中调整前置。'; return; }
          const ids = picker.config.proxies.map(p => p.id);
          if (!ids.includes(item.id)) {
            if (ids.length >= 20) { picker.error.textContent = '此客户已配置 20 个节点，请先在高级配置中移除不用的节点。'; return; }
            ids.push(item.id);
          }
          lock(picker.row.id, true);
          await save(picker.row, picker.config, { node_ids: ids, selected_proxy_id: item.id, rotation_enabled: false,
            enabled: picker.enableAfter ? true : picker.config.enabled }, picker);
        }, 'inline-node-choice');
        choice.dataset.nodeId = item.id;
        const chosen = !picker.config.rotation_enabled && picker.config.selected_proxy_id === item.id;
        choice.setAttribute('aria-label', '选择节点 ' + item.label);
        const labels = { available: '可用', idle: '未验证', unavailable: '不可用', timeout: '超时', error: '验证失败' };
        const info = node('span', chosen ? '当前' : labels[item.status] || '未验证', 'inline-node-health');
        if (item.status === 'available' && item.latency_ms !== null) info.textContent += ' · ' + item.latency_ms + ' ms';
        choice.classList.toggle('is-current', chosen); choice.append(title, info); fragment.append(choice);
      }
      if (!result.nodes.length) fragment.append(node('p', '没有匹配的已保存节点，请调整筛选或到「网络配置」添加。', 'muted'));
      picker.results.replaceChildren(fragment);
      picker.summary.textContent = `共 ${result.total} 个 · 第 ${picker.page} 页`;
      picker.prev.disabled = picker.page === 1; picker.next.disabled = picker.page * 8 >= result.total;
    } catch (error) {
      if (current === picker && version === picker.version) { picker.error.textContent = error.message; picker.results.replaceChildren(); }
    } finally { if (current === picker && version === picker.version) picker.results.setAttribute('aria-busy', 'false'); }
  }
  async function openPicker(row, trigger, enableAfter = false, knownConfig = null) {
    if (busy.has(row.id)) return;
    if (current?.row.id === row.id) { close(true); return; }
    close(); const generation = session;
    const picker = { row, trigger, enableAfter, page: 1, version: 0, saving: false, invalid: false };
    current = picker; trigger.setAttribute('aria-expanded', 'true');
    const heading = node('div', null, 'inline-picker-heading');
    const title = node('strong', row.label + ' · 选择节点'); title.id = 'inline-node-title';
    const dismiss = button('关闭', () => close(true)); heading.append(title, dismiss);
    const hint = node('p', enableAfter ? '选择后启用此客户出口。' : '选择即保存为此客户的固定主节点。', 'inline-picker-hint');
    picker.search = node('input'); picker.search.type = 'search'; picker.search.placeholder = '搜索节点名称或地址'; picker.search.setAttribute('aria-label', '搜索客户出口节点');
    picker.protocol = select([['all', '全部协议'], ['socks5', 'SOCKS5'], ['http', 'HTTP'], ['https', 'HTTPS'], ['hysteria2', 'Hysteria 2']], '客户节点协议');
    picker.status = select([['all', '全部状态'], ['available', '可用'], ['idle', '未验证'], ['unavailable', '不可用'], ['timeout', '超时'], ['error', '验证失败']], '客户节点状态');
    const filters = node('div', null, 'inline-picker-filters'); filters.append(picker.protocol, picker.status);
    picker.results = node('div', '正在读取配置…', 'inline-node-results');
    picker.error = node('p', '', 'form-error'); picker.error.setAttribute('role', 'alert');
    picker.summary = node('span');
    picker.prev = button('上一页', () => { picker.page--; return results(picker); });
    picker.next = button('下一页', () => { picker.page++; return results(picker); });
    picker.prev.disabled = true; picker.next.disabled = true;
    const footer = node('div', null, 'inline-picker-footer'); footer.append(picker.summary, picker.prev, picker.next);
    panel.replaceChildren(heading, hint, picker.search, filters, picker.results, picker.error, footer);
    position(trigger); panel.showPopover(); picker.search.focus();
    picker.search.addEventListener('input', () => { clearTimeout(searchTimer); picker.version++; searchTimer = setTimeout(() => { if (current === picker) { picker.page = 1; void results(picker); } }, 220); });
    for (const el of [picker.protocol, picker.status]) el.addEventListener('change', () => { picker.page = 1; void results(picker); });
    try {
      picker.config = knownConfig || await read(row.id);
      if (generation !== session || current !== picker || !isLoggedIn()) return;
      await results(picker);
    } catch (error) { if (current === picker) { picker.error.textContent = error.message; picker.results.replaceChildren(); } }
  }
  return {
    beforeRender() { close(); },
    reset() { session++; busy.clear(); close(); },
    cells(row) {
      const network = row.network || {}, state = node('td', null, 'license-network-state');
      const toggleButton = button(network.enabled ? '已启用' : '已关闭', () => toggle(row, toggleButton), 'inline-route-switch');
      toggleButton.dataset.inlineNetwork = 'toggle'; toggleButton.setAttribute('role', 'switch'); toggleButton.setAttribute('aria-checked', String(Boolean(network.enabled)));
      toggleButton.setAttribute('aria-label', row.label + '的网络出口'); toggleButton.setAttribute('aria-controls', panel.id);
      toggleButton.disabled = busy.has(row.id); state.setAttribute('aria-busy', String(busy.has(row.id)));
      state.append(toggleButton, node('small', network.inherit_global ? '继承全局' : '独立配置'));
      const name = node('td', null, 'license-network-name');
      const choose = button(network.label || '选择节点', () => openPicker(row, choose), 'inline-route-node');
      choose.dataset.inlineNetwork = 'node'; choose.title = network.label || '从已保存节点中选择';
      choose.setAttribute('aria-label', row.label + '的节点：' + (network.label || '未选择'));
      choose.setAttribute('aria-haspopup', 'dialog'); choose.setAttribute('aria-controls', panel.id); choose.setAttribute('aria-expanded', 'false'); choose.disabled = busy.has(row.id);
      name.append(choose, node('small', network.pre_enabled ? '前置：' + network.pre_label : '无前置'));
      return [state, name];
    },
  };
}
