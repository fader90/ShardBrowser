export function createRouteProbeUI({ api, node, button, getState, isLoggedIn }) {
  const root = document.getElementById('route-chain-preview');
  const results = new Map(), nodePending = new Set();
  let fingerprint = '', controller = null, epoch = 0;
  const labels = { idle: '未验证', checking: '验证中', available: '可用', unavailable: '不通', timeout: '超时', error: '验证失败', cancelled: '已取消' };
  const badge = (result, prefix = '') => {
    const state = result?.status || 'idle', el = node('span', prefix + (labels[state] || labels.idle), 'node-state');
    el.dataset.state = state;
    if (result?.error) el.title = result.error;
    return el;
  };
  const latency = result => node('span', result?.latency_ms > 0 ? result.latency_ms + ' ms' : '— ms', 'route-probe-latency');
  function reset() {
    epoch++; controller?.abort(); controller = null; results.clear(); nodePending.clear(); fingerprint = ''; root.replaceChildren();
  }
  function topology(state) {
    const pre = state.preEnabled ? state.pool.get(state.preId) : null;
    const mains = state.rotation ? [...state.pool.values()].filter(item => !state.preEnabled || item.id !== state.preId)
      : [state.pool.get(state.mainId)].filter(Boolean);
    let warning = '';
    if (!state.enabled) warning = '出口代理已关闭，启用后使用以下链路。';
    else if (state.preEnabled && !pre) warning = '已开启前置节点，请先选择具体节点。';
    else if (!mains.length) warning = '请选择主节点，或向轮循池添加节点。';
    else if (mains.some(main => main.id === pre?.id)) warning = '前置节点与主节点不能是同一个节点。';
    else if (pre && ['http:', 'https:'].includes(new URL(pre.endpoint).protocol)
      && mains.some(main => new URL(main.endpoint).protocol === 'hysteria2:')) warning = 'Hysteria 2 主节点需要支持 UDP 的前置，不能使用 HTTP / HTTPS 前置。';
    return { pre, mains, warning };
  }
  function render() {
    const state = getState();
    if (!state) return;
    const key = JSON.stringify([state.enabled, state.rotation, state.mainId, state.preEnabled, state.preId,
      [...state.pool.values()].map(item => [item.id, item.endpoint, item.revision])]);
    if (key !== fingerprint) { reset(); fingerprint = key; }
    const { pre, mains, warning } = topology(state), busy = Boolean(controller);
    const heading = node('div', null, 'route-chain-heading'), title = node('div');
    title.append(node('h3', '链路走向'), node('p', state.rotation ? `主节点轮循 · ${mains.length} 条候选链路，启动浏览器时选用一条` : '客户端上网顺序 · 按箭头依次连接'));
    const actions = node('div', null, 'route-chain-actions');
    const test = button(busy ? '验证中…' : state.rotation ? '验证全部链路' : '验证整条链路', () => run('chain', mains));
    test.id = 'route-chain-test'; test.disabled = busy || Boolean(warning);
    actions.append(test);
    if (busy) actions.append(button('取消验证', () => { controller?.abort(); }, 'route-probe-cancel'));
    heading.append(title, actions);
    const body = node('div', null, 'route-chain-list');
    for (const main of mains.length ? mains : [null]) {
      const entry = node('div', null, 'route-chain-entry');
      if (main) entry.dataset.primaryId = main.id;
      const flow = node('div', null, 'route-flow'); flow.setAttribute('aria-label', '客户端到目标网站的连接顺序');
      const endpoint = (role, name) => { const el = node('div', null, 'route-flow-end'); el.append(node('small', role), node('strong', name)); return el; };
      const arrow = () => { const el = node('span', '→', 'route-flow-arrow'); el.setAttribute('aria-hidden', 'true'); return el; };
      const card = (role, item) => {
        const el = node('div', null, 'route-flow-node'); el.dataset.role = role;
        el.append(node('small', role === 'pre' ? '前置节点' : '主节点'), node('strong', item?.label || '待选择'));
        if (item) {
          el.title = item.endpoint;
          el.append(node('span', new URL(item.endpoint).protocol.replace(':', '').toUpperCase(), 'route-flow-protocol'));
          const health = node('div', null, 'route-node-health'), checking = nodePending.has(item.id);
          health.append(badge(checking ? { status: 'checking' } : item, '单节点'), latency(checking ? null : item));
          const test = button(checking ? '验证中' : '验证节点', () => run('node', [item])); test.disabled = busy;
          el.append(health, test);
        } else el.append(badge(null));
        return el;
      };
      flow.append(endpoint('起点', '客户端'), arrow());
      if (state.preEnabled) flow.append(card('pre', pre), arrow());
      flow.append(card('main', main), arrow(), endpoint('终点', '目标网站'));
      entry.append(flow);
      const result = main && results.get(main.id), summary = node('div', null, 'route-chain-result');
      summary.setAttribute('role', 'status');
      summary.append(badge(result, '整链'), latency(result));
      if (result?.exit_ip) summary.append(node('span', '出口 IP ' + result.exit_ip, 'route-exit-ip'));
      if (state.rotation && main) { const test = button('验证此链路', () => run('chain', [main])); test.disabled = busy || Boolean(warning); summary.append(test); }
      entry.append(summary);
      if (result?.error) entry.append(node('p', result.error, 'route-chain-error'));
      if (result?.checked_at) entry.append(node('small', '检测时间 ' + new Date(result.checked_at).toLocaleString('zh-CN'), 'route-checked-at'));
      body.append(entry);
    }
    const note = node('p', '绿灯：可用 · 黄灯：验证中 · 红灯：失败 · 灰灯：未验证。延迟由授权服务器实测；整链延迟包含前置、主节点和检测站点响应，不是逐跳延迟。', 'route-chain-note');
    root.replaceChildren(heading);
    if (warning) root.append(node('p', warning, 'route-chain-warning'));
    root.append(body, note);
  }
  async function run(kind, items) {
    if (controller || !items.length) return;
    const state = getState(); if (!state) return;
    if (kind === 'chain' && topology(state).warning) return;
    const current = new AbortController(), opening = epoch; controller = current;
    try {
      for (const item of items) {
        if (current.signal.aborted) break;
        if (kind === 'chain') results.set(item.id, { status: 'checking' }); else nodePending.add(item.id);
        render();
        try {
          const result = await api(kind === 'chain' ? '/v1/admin/network-routes/test' : '/v1/admin/network-config/test',
            kind === 'chain' ? { selected_proxy_id: item.id, pre_proxy_id: state.preEnabled ? state.preId : '' } : { node_id: item.id }, current.signal);
          if (opening !== epoch || !isLoggedIn()) return;
          const checked = result.stale ? { status: 'idle', latency_ms: null, error: '节点已被修改，请重新打开规则后验证。' } : result;
          if (kind === 'chain') results.set(item.id, checked); else Object.assign(item, checked);
        } catch (error) {
          if (opening !== epoch || !isLoggedIn()) return;
          const result = { status: current.signal.aborted ? 'cancelled' : 'error', error: current.signal.aborted ? null : error.message, latency_ms: null, exit_ip: null };
          if (kind === 'chain') results.set(item.id, result); else if (!current.signal.aborted) Object.assign(item, result);
        } finally { if (opening === epoch) nodePending.delete(item.id); }
        if (opening === epoch && isLoggedIn()) render();
      }
    } finally {
      if (controller === current) { controller = null; if (isLoggedIn() && getState()) render(); }
    }
  }
  return { render, reset };
}
