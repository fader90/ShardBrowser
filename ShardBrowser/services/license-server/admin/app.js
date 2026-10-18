let token = '';
let licenses = [];
let total = 0;
let selected = new Set();
let filter = 'all';
let page = 1;
let detailId = null;
let action = null;
let preview = null;
let unbindTarget = null;
let bindTarget = null;
let deleteTarget = null;
let issued = null;
let loading = false;
const busyDialogs = new Set();
const $ = id => document.getElementById(id);
const SESSION_TOKEN_KEY = 'niuniu-license-admin-token';
const messages = {
  unauthorized: '管理令牌不正确或已失效，请重新登录。', rate_limited: '操作过于频繁，请一分钟后重试。',
  invalid_value: '请检查客户备注、授权期限和设备数量。', not_found: '记录不存在，请刷新列表。', internal_error: '服务器处理失败，请稍后重试。',
  renewal_would_expire: '减期后授权将到期或已过期，请输入更小的减期天数。',
  device_limit_below_bound: '设备上限不能低于当前绑定数量，请先在详情中解绑多余设备。整个批次均未修改。',
  disable_before_delete: '请先停用授权后再删除。', unbind_before_delete: '请先解绑全部设备后再删除。',
  device_already_bound: '此设备已在当前授权中。', license_disabled: '请先恢复授权再绑定设备。', expired: '授权已到期，请先续期再绑定设备。',
  revision_conflict: '记录已被更新或设备绑定发生变化，本次未提交。请刷新后重新预览。',
  invalid_selection: '请选择 1–100 条不同的授权。', preview_required: '请先预览，再确认提交。', invalid_action: '当前操作不受支持，请刷新页面。',
};
const stateText = { active: '使用中', pending: '待激活', expired: '已到期', disabled: '已停用', expiring: '即将到期' };
function state(row) {
  if (row.disabled) return 'disabled';
  if (row.expires_at !== null && row.expires_at <= Date.now() / 1000) return 'expired';
  if (row.activated_at === null) return 'pending';
  if (row.expires_at !== null && row.expires_at <= Date.now() / 1000 + 7 * 86400) return 'expiring';
  return 'active';
}
function message(text, error = false) { $('message').textContent = text; $('message').classList.toggle('error', error); }
function showWorkspace() {
  $('admin-token').value = '';
  $('login').hidden = true; $('workspace').hidden = false; $('logout').hidden = false; $('new-license').disabled = false;
  document.body.classList.remove('auth-locked');
}
function clearSessionToken() {
  try { sessionStorage.removeItem(SESSION_TOKEN_KEY); } catch {}
}
async function api(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(path, { method: body === undefined ? 'GET' : 'POST', signal: controller.signal,
      headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await res.json();
    if (!res.ok) { const e = new Error(messages[value.error] || '操作失败，请刷新列表后重试。'); e.code = value.error; throw e; }
    return value;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('请求超时。请刷新列表核对结果后再操作，避免重复提交。');
    throw e;
  } finally { clearTimeout(timer); }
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
const date = (value, compact = false) => value ? new Date(value * 1000).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', ...(compact ? {} : { hour: '2-digit', minute: '2-digit' }) }) : '—';
function localDate(value) { const d = new Date(value * 1000); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
function badge(row) { const s = state(row); return node('span', stateText[s], 'status-pill ' + s); }
function occupied(row) { return row.activations.filter(device => !device.unbound); }
function term(row) {
  if (row.days === null) return '永久授权';
  return row.activated_at === null ? `首次激活后 ${row.days} 天` : date(row.expires_at);
}
function filtered() {
  const search = $('search').value.trim().toLocaleLowerCase(); const type = $('type-filter').value;
  const items = licenses.filter(row => {
    const s = state(row);
    if (filter !== 'all' && !(filter === 'active' ? ['active', 'expiring'].includes(s) : s === filter)) return false;
    if (type === 'permanent' && row.days !== null || type === 'timed' && row.days === null) return false;
    return !search || [row.label, row.hint, row.id, ...row.activations.flatMap(d => [d.device_name, d.device_id])].some(text => text.toLocaleLowerCase().includes(search));
  });
  const sort = $('sort').value;
  if (sort === 'expiry') items.sort((a, b) => (a.expires_at ?? Infinity) - (b.expires_at ?? Infinity));
  if (sort === 'name') items.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN', { numeric: true }));
  return items;
}
function setFilter(value) { filter = value; resetView(); }
function resetView() { selected.clear(); page = 1; render(); }
function render() {
  const all = licenses.length;
  const active = licenses.filter(r => ['active', 'expiring'].includes(state(r))).length;
  const counts = { all, active, pending: licenses.filter(r => state(r) === 'pending').length, expiring: licenses.filter(r => state(r) === 'expiring').length, disabled: licenses.filter(r => state(r) === 'disabled').length };
  for (const [key, value] of Object.entries(counts)) $('nav-' + key).textContent = value;
  $('metric-total').textContent = total;
  $('metric-total-note').textContent = total > all ? `当前加载最新 ${all} 条` : '全部客户授权';
  $('metric-active').textContent = active; $('metric-expiring').textContent = counts.expiring;
  $('metric-devices').textContent = licenses.reduce((n, row) => n + occupied(row).length, 0);
  document.querySelectorAll('[data-filter]').forEach(btn => { btn.classList.toggle('active', btn.classList.contains('nav-item') && btn.dataset.filter === filter); btn.classList.toggle('selected', btn.parentElement.classList.contains('filter-tabs') && btn.dataset.filter === filter); btn.setAttribute('aria-pressed', String(btn.dataset.filter === filter)); });
  $('registry-title').firstChild.textContent = (filter === 'all' ? '授权列表' : stateText[filter] + '授权') + ' ';
  const items = filtered(); const size = Number($('page-size').value); const pages = Math.max(1, Math.ceil(items.length / size)); page = Math.min(page, pages);
  const visible = items.slice((page - 1) * size, page * size);
  $('count').textContent = items.length;
  $('filter-summary').textContent = total > all ? `共 ${total} 条，当前检索最新 ${all} 条` : `共 ${items.length} 条记录`;
  $('licenses').replaceChildren();
  for (const row of visible) {
    const tr = node('tr'); tr.classList.toggle('is-selected', selected.has(row.id));
    const check = document.createElement('input'); check.type = 'checkbox'; check.checked = selected.has(row.id); check.setAttribute('aria-label', '选择 ' + row.label);
    check.addEventListener('change', () => { if (check.checked && selected.size >= 100) { check.checked = false; message('单次最多选择 100 项。', true); return; } if (check.checked) selected.add(row.id); else selected.delete(row.id); render(); });
    const tdCheck = node('td', null, 'check-cell'); tdCheck.append(check);
    const name = node('td', null, 'name-cell'); name.append(button(row.label, () => openDetail(row.id)), node('small', row.hint));
    const status = node('td'); status.append(badge(row));
    const period = node('td', null, 'term-cell'); period.append(node('strong', term(row)), node('small', row.days === null ? '定期联网续验' : row.activated_at === null ? '尚未开始计时' : '到期后限制新启动'));
    const activeDevices = occupied(row); const seats = node('td'); const seat = node('span', `${activeDevices.length} / ${row.max_devices}`, 'seat'); const bar = node('span', null, 'seat-bar'); const fill = node('span', null, 'seat-fill'); fill.style.setProperty('--fill', `${Math.min(100, activeDevices.length / row.max_devices * 100)}%`); bar.append(fill); seat.append(bar); seats.append(seat);
    const created = node('td', date(row.created_at, true));
    const controls = node('td'); const actions = node('div', null, 'row-actions'); actions.append(button('详情 / 编辑', () => openDetail(row.id)));
    const canBind = !row.disabled && (row.expires_at === null || row.expires_at > Date.now() / 1000) && activeDevices.length < row.max_devices;
    if (canBind) actions.append(button('绑定设备', () => openBindDialog(row)));
    actions.append(button('续期', () => openAction('renew', [row.id]))); controls.append(actions);
    tr.append(tdCheck, name, status, period, seats, created, controls); $('licenses').append(tr);
  }
  $('empty').hidden = items.length > 0;
  $('select-page').checked = visible.length > 0 && visible.every(row => selected.has(row.id));
  $('select-page').indeterminate = visible.some(row => selected.has(row.id)) && !$('select-page').checked;
  $('select-page').disabled = !visible.length;
  $('select-page').onchange = () => { if ($('select-page').checked) { const ids = new Set([...selected, ...visible.map(r => r.id)]); if (ids.size > 100) { message('单次最多选择 100 项，请减少选择。', true); render(); return; } selected = ids; } else for (const r of visible) selected.delete(r.id); render(); };
  $('bulkbar').hidden = selected.size === 0; $('selected-count').textContent = `已选 ${selected.size} 项`;
  $('page-summary').textContent = items.length ? `第 ${(page - 1) * size + 1}–${Math.min(page * size, items.length)} 条` : '0 条记录';
  $('page-number').textContent = `${page} / ${pages}`; $('prev-page').disabled = page === 1; $('next-page').disabled = page === pages;
}
async function load() {
  if (loading) return;
  loading = true; $('reload').disabled = true;
  try {
    const value = await api('/v1/admin/licenses'); licenses = value.licenses; total = value.total ?? licenses.length;
    const ids = new Set(licenses.map(r => r.id)); selected = new Set([...selected].filter(id => ids.has(id)));
    render(); $('last-loaded').textContent = '最近刷新 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } finally { loading = false; $('reload').disabled = false; }
}
function openDialog(id) { const dialog = $(id); if (!dialog.open) dialog.showModal(); }
function closeDialog(id) { if (busyDialogs.has(id)) return; $(id).close(); }
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('cancel', event => {
  if (busyDialogs.has(dialog.id) || dialog.id === 'issued-dialog') event.preventDefault();
});
document.querySelectorAll('[data-close]').forEach(btn => btn.addEventListener('click', () => closeDialog(btn.dataset.close)));
async function submit(dialogId, btn, errorId, fn) {
  if (busyDialogs.has(dialogId)) return;
  busyDialogs.add(dialogId); btn.disabled = true; $(errorId).textContent = '';
  const fields = [...$(dialogId).querySelectorAll('input,select,textarea')].map(el => [el, el.disabled]);
  fields.forEach(([el]) => { el.disabled = true; });
  try { await fn(); } catch (e) { $(errorId).textContent = e.message || '连接失败，请检查网络后重试。'; }
  finally { fields.forEach(([el, disabled]) => { el.disabled = disabled; }); busyDialogs.delete(dialogId); btn.disabled = false; }
}
function openDetail(id) {
  const row = licenses.find(r => r.id === id); if (!row) return;
  detailId = id;
  const summary = node('div', null, 'detail-summary'); summary.append(badge(row), node('h3', row.label), node('code', row.hint));
  const dates = node('dl', null, 'detail-dates');
  for (const [key, value] of [['授权期限', term(row)], ['创建时间', date(row.created_at)], ['首次激活', date(row.activated_at)], ['授权编号', row.id]]) { const pair = node('div'); pair.append(node('dt', key), node('dd', value)); dates.append(pair); }
  summary.append(dates); $('detail-summary').replaceChildren(summary);
  $('edit-label').value = row.label; $('edit-devices').value = row.max_devices;
  const activeDevices = occupied(row);
  $('edit-devices').min = Math.max(1, activeDevices.length);
  $('edit-device-help').textContent = `已占用 ${activeDevices.length} 个设备名额，当前上限 ${row.max_devices} 台。上限不能低于占用数量。`;
  $('edit-validity').value = 'unchanged'; $('edit-days-option').hidden = row.activated_at !== null; $('edit-expiry-option').hidden = row.activated_at === null;
  $('edit-days').value = row.days ?? 30;
  $('edit-expiry').value = localDate(row.expires_at ?? Math.floor(Date.now() / 1000) + 30 * 86400);
  syncValidity(); $('edit-error').textContent = '';
  $('single-toggle').textContent = row.disabled ? '恢复授权' : '停用授权';
  $('bound-count').textContent = `${activeDevices.length} / ${row.max_devices}`;
  $('device-list').replaceChildren();
  if (!row.activations.length) $('device-list').append(node('p', '暂无设备记录。可添加设备标识，目标电脑仍需用激活码完成激活。', 'muted'));
  for (const device of row.activations) {
    const card = node('div', null, 'device'); const head = node('div', null, 'device-head');
    const deviceState = device.unbound ? '已解绑' : device.confirmed ? '已绑定' : '等待设备激活';
    head.append(node('strong', device.device_name), node('span', deviceState, 'device-state'));
    if (device.unbound && activeDevices.length < row.max_devices && !row.disabled && (row.expires_at === null || row.expires_at > Date.now() / 1000)) head.append(button('重新绑定', () => openBindDialog(row, device)));
    else head.append(button('解绑', () => {
      unbindTarget = { id: row.id, revision: row.revision, activation_id: device.id };
      $('confirm-body').textContent = `确认解绑「${row.label}」下的「${device.device_name}」？解绑后可释放 1 个设备名额。`;
      $('confirm-error').textContent = ''; openDialog('confirm-dialog');
    }));
    card.append(head, node('code', device.device_id), node('small', device.confirmed ? '最近联网：' + date(device.last_seen) : '等待此设备输入激活码完成绑定')); $('device-list').append(card);
  }
  const canBind = !row.disabled && (row.expires_at === null || row.expires_at > Date.now() / 1000) && activeDevices.length < row.max_devices;
  $('bind-device-open').hidden = !canBind;
  $('delete-license-open').disabled = !row.disabled || activeDevices.length > 0;
  $('delete-license-open').textContent = activeDevices.length ? '先解绑设备后可删除' : row.disabled ? '删除授权' : '先停用授权后可删除';
  openDialog('detail-dialog');
}
function openBindDialog(row, device) {
  if (row.disabled || row.expires_at !== null && row.expires_at <= Date.now() / 1000 || !device && occupied(row).length >= row.max_devices) {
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
  event.preventDefault(); const row = licenses.find(r => r.id === detailId); if (!row) return;
  const validity = $('edit-validity').value;
  const body = { action: 'edit', label: $('edit-label').value.trim(), max_devices: Number($('edit-devices').value), validity, expected_revision: row.revision };
  if (validity === 'days') body.days = Number($('edit-days').value);
  if (validity === 'expiry') body.expires_at = Math.floor(new Date($('edit-expiry').value).getTime() / 1000);
  submit('detail-dialog', event.submitter, 'edit-error', async () => {
    await api('/v1/admin/licenses/' + row.id, body); await load(); openDetail(row.id); message('授权信息已保存，客户端下次联网续验后同步。');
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
      await load(); if ($('detail-dialog').open && detailId) openDetail(detailId);
      message(`批量操作完成：已更新 ${result.changed} 项，跳过 ${result.skipped} 项。`);
    }
  }).then(() => { if (preview?.value.changed === 0) btn.disabled = true; });
});
$('confirm-unbind').addEventListener('click', event => {
  if (!unbindTarget) return; const target = { ...unbindTarget };
  submit('confirm-dialog', event.currentTarget, 'confirm-error', async () => {
    await api('/v1/admin/licenses/' + target.id, { action: 'unbind', activation_id: target.activation_id, expected_revision: target.revision });
    $('confirm-dialog').close(); await load(); openDetail(target.id); message('设备已解绑，名额已释放。');
  });
});
$('bind-device-open').addEventListener('click', () => {
  const row = licenses.find(r => r.id === detailId); if (row) openBindDialog(row);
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
    $('bind-dialog').close(); await load(); if ($('detail-dialog').open) openDetail(target.id);
    message('设备已登记名额，请在目标电脑中输入激活码完成激活。');
  });
});
$('delete-license-open').addEventListener('click', () => {
  const row = licenses.find(r => r.id === detailId); if (!row) return;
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
$('single-toggle').addEventListener('click', () => { const row = licenses.find(r => r.id === detailId); if (row) openAction('set_disabled', [row.id], !row.disabled); });
for (const [id, kind, disabled] of [['bulk-renew', 'renew'], ['bulk-devices', 'set_devices'], ['bulk-enable', 'set_disabled', false], ['bulk-disable', 'set_disabled', true]]) $(id).addEventListener('click', () => openAction(kind, [...selected], disabled));
$('clear-selection').addEventListener('click', () => { selected.clear(); render(); });
$('prev-page').addEventListener('click', () => { page--; render(); }); $('next-page').addEventListener('click', () => { page++; render(); });
$('page-size').addEventListener('change', () => { page = 1; render(); });
$('search').addEventListener('input', resetView); $('type-filter').addEventListener('change', resetView); $('sort').addEventListener('change', () => { page = 1; render(); });
document.querySelectorAll('[data-filter]').forEach(btn => btn.addEventListener('click', () => { if (token) setFilter(btn.dataset.filter); }));
$('reload').addEventListener('click', () => load().then(() => message('授权列表已刷新。')).catch(e => message(e.message, true)));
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
  const rows = selected.size ? licenses.filter(row => selected.has(row.id)) : filtered();
  const csv = value => { const v = String(value); return '"' + (/^[=+\-@\t\r\n]/.test(v) ? "'" : '') + v.replaceAll('"', '""') + '"'; };
  const values = [['客户备注', '激活码摘要', '状态', '授权期限', '已绑定设备', '设备上限', '创建时间'], ...rows.map(row => [row.label, row.hint, stateText[state(row)], term(row), row.activations.length, row.max_devices, date(row.created_at)])];
  download('\ufeff' + values.map(row => row.map(csv).join(',')).join('\r\n'), 'niuniu-licenses.csv', 'text/csv;charset=utf-8'); message(`已导出 ${rows.length} 条授权摘要。完整激活码仅在创建时显示。`);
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
  token = ''; clearSessionToken(); licenses = []; total = 0; selected.clear(); detailId = null; action = null; preview = null; unbindTarget = null; bindTarget = null; deleteTarget = null; issued = null; filter = 'all'; page = 1;
  document.querySelectorAll('dialog').forEach(dialog => dialog.close());
  $('new-code').value = ''; $('issued-label').textContent = ''; $('detail-summary').replaceChildren(); $('device-list').replaceChildren(); $('preview-items').replaceChildren();
  $('edit-form').reset(); $('create-form').reset(); $('custom-days-field').hidden = true;
  $('search').value = ''; $('type-filter').value = 'all'; $('sort').value = 'created';
  document.body.classList.add('auth-locked');
  $('login').hidden = false; $('workspace').hidden = true; $('logout').hidden = true; $('new-license').disabled = true; render(); message('已退出管理。'); $('admin-token').focus();
});
fetch('/health').then(res => { if (!res.ok) throw new Error(); return res.json(); }).then(value => {
  $('connection').lastChild.textContent = '服务运行正常'; $('service-version').textContent = 'v' + value.version;
}).catch(() => { $('connection').classList.add('offline'); $('connection').lastChild.textContent = '服务暂不可用'; });
void loadCaptcha().catch(e => { $('captcha-question').textContent = '验证码加载失败'; $('login-error').textContent = e.message; });
try {
  token = sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
} catch { token = ''; }
if (token) {
  const savedToken = token; const btn = $('login-form').querySelector('button[type="submit"]');
  btn.disabled = true;
  load().then(() => { showWorkspace(); })
    .catch(e => {
      if (e.code === 'unauthorized') { clearSessionToken(); token = ''; }
      $('login-error').textContent = e.code === 'unauthorized'
        ? '保存的管理令牌已失效，请重新输入。'
        : '暂时无法连接授权服务；会话令牌已保留，刷新页面可重试。';
      if (e.code !== 'unauthorized') token = savedToken;
    }).finally(() => { btn.disabled = false; });
}
