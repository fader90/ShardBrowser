import { Workspace, Layout, regionLabels, panelLimits, stateLabels, templates, proxyChoices } from './single-window-model.mjs';
const store = new Workspace();
const catalog = store.platforms;
const storageKey = 'shardx-single-window-layout-v1';
let savedLayout, storageAvailable = true;
try { savedLayout = JSON.parse(localStorage.getItem(storageKey) || 'null'); } catch { storageAvailable = false; }
const layout = new Layout(savedLayout);
const drawers = { profiles: false, inspector: false };
const $ = s => document.querySelector(s);
const escape = v => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let filter = 'all', toastTimer;
const mark = key => `<span class="service-mark ${key}" style="--service:${catalog[key].color}" aria-hidden="true">${escape(catalog[key].mark)}</span>`;
const row = (key, value, mono = false) => `<div class="kv"><dt>${key}</dt><dd${mono ? ' class="mono"' : ''}>${escape(value)}</dd></div>`;
function notify(text) {
  $('#notice').textContent = text; $('#notice').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#notice').hidden = true; }, 3000);
}
function renderServices() {
  $('#serviceList').innerHTML = Object.entries(catalog).map(([key, service]) => `<button class="service-button${filter === key ? ' active' : ''}" data-filter="${key}" title="${escape(service.name)}" aria-label="${escape(service.name)} 平台" aria-pressed="${filter === key}">${mark(key)}<span class="rail-count">${store.profiles.filter(p => p.platform === key).length}</span></button>`).join('');
  const all = $('[data-filter="all"]'); all.classList.toggle('active', filter === 'all'); all.setAttribute('aria-pressed', String(filter === 'all'));
}
function profileMarkup(p, quick = false) {
  return `<div class="profile-entry${p.id === store.activeId ? ' selected' : ''}"><button class="profile${p.id === store.activeId ? ' active' : ''}" data-profile="${p.id}" aria-pressed="${p.id === store.activeId}">${mark(p.platform)}<span class="profile-copy"><strong>${escape(p.name)}</strong><small>${stateLabels[p.state]} · ${proxyChoices[p.proxy].name}</small></span>${p.unread ? `<span class="profile-count" aria-label="${p.unread} 条演示未读">${p.unread}</span>` : ''}</button>${quick ? '' : `<button class="profile-edit" data-edit-profile="${p.id}" aria-label="编辑 ${escape(p.name)} 档案" title="编辑档案、代理和指纹">⚙</button>`}</div>`;
}
function renderProfiles() {
  const query = $('#search').value.toLocaleLowerCase();
  const view = $('#accountView').value;
  const profiles = store.profiles.filter(p => (filter === 'all' || p.platform === filter) && `${p.name} ${catalog[p.platform].name}`.toLocaleLowerCase().includes(query) && (view === 'all' || (view === 'unread' ? p.unread > 0 : p.state !== 'connected')));
  if ($('#accountSort').value === 'name') profiles.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  $('#profiles').innerHTML = profiles.map(p => profileMarkup(p)).join('') || '<div class="empty"><p>没有匹配的账号</p><button class="button" data-action="add">＋ 添加账号</button></div>';
  $('#profileCount').textContent = profiles.length;
  $('#profileHeading').textContent = filter === 'all' ? '全部账号' : catalog[filter].name;
}
function renderSwitchList() {
  const query = $('#switchSearch').value.toLocaleLowerCase();
  $('#switchList').innerHTML = store.profiles.filter(p => `${p.name} ${catalog[p.platform].name}`.toLocaleLowerCase().includes(query)).map(p => profileMarkup(p, true)).join('') || '<p class="empty">没有匹配的账号</p>';
}
function renderInspector() {
  const p = store.active, template = templates[p.template], proxy = proxyChoices[p.proxy];
  $('#inspectorContent').innerHTML = `
    <div class="identity-card"><span class="avatar">${escape(p.name.slice(0, 1))}</span><div><strong>${escape(p.name)}</strong><p>${escape(catalog[p.platform].name)} · 独立档案</p></div></div>
    <span class="pill">◇ 配置预览 · 尚未检测真实环境</span>
    <section class="inspect-section" style="margin-top:16px"><h3>平台与会话<button class="text-button" data-action="reset-login">演示重新登录</button></h3><dl>${row('登录状态', `${stateLabels[p.state]} · 演示`)}${row('档案 ID', p.id, true)}${row('会话边界', '当前 profile 的用户数据目录')}</dl><small class="note">运行状态与登录状态分开显示。切换账号保留页面，不等于退出登录。</small></section>
    <section class="inspect-section"><h3>代理连接<button class="text-button" data-action="edit">编辑</button></h3><dl>${row('绑定代理', proxy.name)}${row('协议', proxy.protocol)}${row('地址', proxy.address, true)}${row('出口检测', '未执行真实检测')}${row('WebRTC', {auto:'自动', tcp_only:'仅 TCP', block:'阻止'}[p.webrtc])}</dl></section>
    <section class="inspect-section"><h3>设备指纹<button class="text-button" data-action="edit">编辑</button></h3><dl>${row('模板', template.name)}${row('User Agent', template.ua)}${row('WebGL', template.gpu)}${row('屏幕', template.screen)}${row('CPU / 内存', template.cpu)}${row('Canvas', p.canvas === 'auto' ? '自动噪声' : '真实')}</dl></section>
    <section class="inspect-section"><h3>区域与语言<button class="text-button" data-action="edit">编辑</button></h3><dl>${row('时区', p.timezone, true)}${row('语言', p.language)}</dl></section>
    <small class="note">${escape(p.notes || '尚未填写备注')}<br>以上数据为设计示例。真实登录由官方页面完成；此处没有密码、验证码或登录令牌。</small>`;
}
function renderTabs() {
  const p = store.active;
  $('#tabs').innerHTML = p.tabs.map(t => `<div class="tab${t.id === p.activeTab ? ' active' : ''}"><button class="tab-select" role="tab" aria-controls="viewport" aria-selected="${t.id === p.activeTab}" data-tab="${t.id}">${mark(p.platform)}<span>${escape(t.title)}</span></button><button class="tab-close" data-close-tab="${t.id}" aria-label="关闭 ${escape(t.title)} 标签"${p.tabs.length === 1 ? ' disabled' : ''}>×</button></div>`).join('');
  $('#address').textContent = p.tabs.find(t => t.id === p.activeTab).url;
}
function loginContent(p) {
  const service = catalog[p.platform];
  const plans = {
    whatsapp: { title:'把客户沟通，留在这个窗口。', intro:'关联已有 WhatsApp 账号，继续处理消息。', steps:['在手机 WhatsApp 中打开「已关联设备」。','选择关联设备，并扫描官方网页显示的二维码。','完成关联后，回到当前档案继续工作。'] },
    telegram: { title:'你的社群，在同一个工作区。', intro:'使用 Telegram 官方 WebK 页面授权当前设备。', steps:['在已登录的 Telegram 客户端打开设备设置。','按官方页面提示扫描二维码并确认授权。','如果要求额外验证，继续在官方页面完成。'] },
    facebook: { title:'品牌运营，从一个账号开始。', intro:'在本档案的 Facebook 官方网页中完成登录。', steps:['打开 Facebook 官方登录页面。','按照页面提供的方式登录账号。','若出现双重验证或身份确认，保留原页面继续操作。'] },
  };
  let {title, intro, steps} = plans[p.platform] || { title: '在独立档案中继续你的工作。', intro: `为 ${service.name} 配置独立的浏览器环境。`, steps: ['确认当前档案的代理和设备配置。','在网站原始页面中完成登录及额外验证。','切换账号保留各自的页面、会话与草稿。'] };
  let buttons = `<button class="button primary" data-action="state" data-state="verifying">演示：下一步验证 →</button><button class="button" data-action="state" data-state="connected">演示：已完成登录</button>`;
  if (p.state === 'expired') {
    title = '二维码已过期，重新获取即可。'; intro = '演示中的过期提示不代表账号失效，也不会清理此档案。';
    steps = ['保留当前档案与代理配置。','在官方页面刷新二维码。','从已登录的手机客户端重新扫描并确认。'];
    buttons = '<button class="button primary" data-action="state" data-state="qr">演示：刷新二维码 ↻</button>';
  } else if (p.state === 'verifying') {
    title = '继续完成官方验证。'; intro = p.platform === 'facebook' ? '可能出现双重验证或其他身份确认，实际步骤以 Facebook 页面为准。' : '如果官方页面要求验证码或两步验证，请在原页面继续。';
    steps = ['保持当前页面、档案与代理不变。','在官方界面完成额外验证。','由真实页面结果决定是否登录成功。'];
    buttons = '<button class="button primary" data-action="state" data-state="connected">演示：验证完成 →</button><button class="button" data-action="reset-login">返回登录引导</button>';
  } else if (p.state === 'offline') {
    title = '连接中断，先保留你的会话。'; intro = '暂时断网不等于退出登录。恢复连接时先尝试当前会话，避免反复扫码。';
    steps = ['检查网络与当前档案代理。','重连后从官方页面确认登录状态。','只有页面要求重新登录时，才回到登录流程。'];
    buttons = '<button class="button primary" data-action="state" data-state="connected">演示：重连成功 ↻</button><button class="button" data-action="edit">查看代理配置</button>';
  } else if (p.state === 'unknown') {
    title = '先确认页面，再判断登录状态。'; intro = '页面未加载完成、检测失败或网页结构变化时，不把账号直接判为已退出。';
    steps = ['显示当前档案的真实官方网页。','保留会话数据，等待页面加载完成。','由用户或经验证的检测器确认状态。'];
    buttons = '<button class="button primary" data-action="reset-login">演示：页面要求登录</button><button class="button" data-action="state" data-state="connected">演示：页面已登录</button>';
  } else if (p.platform === 'telegram' && p.state === 'login') {
    title = '也可以使用手机号登录。'; intro = '手机号、验证码及额外验证均在 Telegram 官方页面填写。';
    steps = ['在官方 Web 页面选择手机号登录。','按官方提示完成验证码确认。','如已设置两步验证，继续完成密码验证。'];
  }
  if (p.platform === 'telegram' && p.state === 'qr') buttons += '<button class="button" data-action="state" data-state="login">演示：使用手机号</button>';
  const qr = ['qr', 'expired'].includes(p.state);
  return `<div class="login-layout"><div><div class="eyebrow">${escape(service.name.toUpperCase())} / ${stateLabels[p.state]}</div><h1>${escape(title)}</h1><p>${escape(intro)}</p><ol class="steps">${steps.map(s => `<li>${s}</li>`).join('')}</ol><div class="login-actions">${buttons}</div></div>${qr ? `<div class="qr-illustration"><span class="scan-glyph" aria-hidden="true">⌗</span><strong>${p.state === 'expired' ? '授权过期示意' : '扫码授权示意'}</strong><small>非二维码 · 不可扫码</small></div>` : '<div class="auth-illustration" aria-hidden="true">◇<small>官方页面完成验证</small></div>'}</div><div class="flow-foot">此处为流程示意。正式产品显示完整官方网页，并保留其弹窗、权限与登录步骤；不会用此卡片代替真实登录页面。</div>`;
}
function connectedContent(p) {
  if (catalog[p.platform].custom) return `<div class="fb-dashboard"><div class="eyebrow">CUSTOM APP / 配置流程演示</div><h1>${escape(catalog[p.platform].name)}</h1><p>当前档案：${escape(p.name)}</p><div class="config-summary"><strong>网站入口</strong><p>${escape(catalog[p.platform].url)}</p></div><p>此处演示自定义应用的档案配置及切换。真实网站页面、登录和会话承载将在浏览器内核接入后显示。</p><button class="button" data-action="edit">查看代理与指纹</button></div>`;
  if (p.platform === 'facebook') return `<div class="fb-dashboard"><div class="eyebrow">FACEBOOK / WORKSPACE PREVIEW</div><h1>品牌运营，各有归属。</h1><p>当前为「${escape(p.name)}」档案。主页、消息和商务工具在同一身份下使用；切换档案时保留各自的登录环境。</p><div class="metrics"><div class="metric"><span>主页动态 · 示例</span><strong>12</strong><small>待处理内容</small></div><div class="metric"><span>消息 · 示例</span><strong>8</strong><small>近期会话</small></div><div class="metric"><span>通知 · 示例</span><strong>3</strong><small>需要关注</small></div></div><div class="login-actions"><button class="button primary" data-action="notify" data-message="正式产品将在当前档案打开 Meta Business Suite；此处仅展示工作流。">商务工具入口示意 ↗</button><button class="button" data-action="edit">查看账号环境</button></div></div>`;
  const tg = p.platform === 'telegram';
  return `<div class="chat-layout"><aside class="chat-list" aria-label="演示会话列表"><div class="chat-list-label">${tg ? '社群与消息' : '近期会话'}<span>示例</span></div><div class="chat-item selected"><span class="avatar">${tg ? 'G' : 'AL'}</span><div><strong>${tg ? 'Growth Community' : 'Alex Lee'}</strong><p>${tg ? '欢迎加入我们的社群' : '请问今天可以发货吗？'}</p></div></div><div class="chat-item"><span class="avatar">MK</span><div><strong>Marketing Team</strong><p>明天的内容已准备好</p></div></div><div class="chat-item"><span class="avatar">JL</span><div><strong>Jamie Liu</strong><p>好的，谢谢！</p></div></div></aside><section class="conversation" aria-label="会话预览"><div class="conversation-head"><span class="status-dot"></span>${tg ? 'Growth Community' : 'Alex Lee'}<small>示例会话</small></div><div class="messages"><p class="day">今天 · 演示内容</p><div class="bubble">${tg ? '欢迎来到社群，新一周的活动已更新。' : '你好，请问这笔订单今天可以发货吗？'}<time>09:41</time></div><div class="bubble out">${tg ? '收到，我稍后会在这里同步进展。' : '可以的，我们会在发货后同步物流信息。'}<time>09:42 ✓✓</time></div><div class="bubble">${tg ? '好的，谢谢你的支持。' : '太好了，谢谢！'}<time>09:43</time></div></div><div class="composer"><input id="draft" aria-label="演示消息草稿" value="${escape(p.draft)}" placeholder="输入草稿，切换档案后仍保留…"><button class="button soft" data-action="notify" data-message="草稿已保留在本档案的演示内存中，未发送任何消息。">仅保留草稿</button></div></section></div>`;
}
function renderViewport() {
  const p = store.active, service = catalog[p.platform];
  $('#viewport').innerHTML = `<div class="service-page"><header class="platform-header"><div class="platform-brand">${mark(p.platform)}${escape(service.name)}<span style="font-weight:400;color:#6f8173">/ ${escape(p.name)}</span></div><span class="preview-tag">界面示意</span></header>${p.state === 'connected' ? connectedContent(p) : loginContent(p)}</div>`;
  $('#viewport').scrollTop = 0;
}
function render() {
  const p = store.active;
  renderServices(); renderProfiles(); renderTabs(); renderInspector(); renderViewport();
  $('#sessionStatus').textContent = `${stateLabels[p.state]} · 演示`;
  $('#sessionPlatform').textContent = catalog[p.platform].name;
  $('#statusDot').className = `status-dot ${p.state === 'connected' ? '' : p.state === 'offline' ? 'offline' : 'pending'}`;
  $('#scenario').innerHTML = catalog[p.platform].states.map(s => `<option value="${s}"${s === p.state ? ' selected' : ''}>${stateLabels[s]}</option>`).join('');
  $('#contextLabel').textContent = `${p.name} · ${proxyChoices[p.proxy].name}`;
  $('#domainLabel').textContent = catalog[p.platform].custom ? '自定义网站' : '官方域名';
  applyLayout();
}
function openEditor() {
  const p = store.active;
  $('#editProxy').innerHTML = Object.entries(proxyChoices).map(([id, v]) => `<option value="${id}">${v.name}</option>`).join('');
  $('#editTemplate').innerHTML = Object.entries(templates).map(([id, v]) => `<option value="${id}">${v.name}</option>`).join('');
  for (const key of ['name','proxy','template','timezone','language','webrtc','canvas','notes']) $('#edit' + key[0].toUpperCase() + key.slice(1)).value = p[key];
  $('#editError').textContent = ''; $('#editDialog').showModal();
}
function fillConfigChoices(prefix) {
  $('#' + prefix + 'Proxy').innerHTML = Object.entries(proxyChoices).map(([id, v]) => `<option value="${id}">${v.name}</option>`).join('');
  $('#' + prefix + 'Template').innerHTML = Object.entries(templates).map(([id, v]) => `<option value="${id}">${v.name}</option>`).join('');
}
function updateAddSummary() {
  const proxy = proxyChoices[$('#addProxy').value], template = templates[$('#addTemplate').value];
  $('#addConfigSummary').innerHTML = `<strong>${escape(template.name)}</strong><p>${escape(template.ua)} · ${escape(template.gpu)} · ${escape(template.screen)}</p><small>${escape(proxy.protocol)} · ${escape(proxy.address)} · 示例配置，未检测出口</small>`;
}
function openAdd(platform) {
  $('#addPlatform').innerHTML = Object.entries(catalog).map(([key, service]) => `<option value="${key}">${escape(service.name)}</option>`).join('');
  $('#addPlatform').value = Object.hasOwn(catalog, platform) ? platform : filter === 'all' ? 'whatsapp' : filter;
  $('#addName').value = ''; $('#addError').textContent = '';
  fillConfigChoices('add'); $('#addProxy').value = 'direct'; $('#addTemplate').value = 'windows';
  $('#addTimezone').value = proxyChoices.direct.zone; $('#addLanguage').value = proxyChoices.direct.language;
  $('#addWebrtc').value = 'auto'; $('#addCanvas').value = 'auto';
  updateAddSummary(); $('#addDialog').showModal();
}
function selectProfile(id) {
  store.select(id); drawers.profiles = false; drawers.inspector = false;
  if ($('#switchDialog').open) $('#switchDialog').close();
  render();
}
$('#profiles').addEventListener('click', e => {
  const edit = e.target.closest('[data-edit-profile]'), button = e.target.closest('[data-profile]');
  if (edit) { selectProfile(edit.dataset.editProfile); openEditor(); }
  else if (button) selectProfile(button.dataset.profile);
});
$('#switchList').addEventListener('click', e => { const button = e.target.closest('[data-profile]'); if (button) selectProfile(button.dataset.profile); });
$('#servicesPanel').addEventListener('click', e => {
  const button = e.target.closest('[data-filter]'); if (!button) return;
  filter = button.dataset.filter; $('#search').value = ''; $('#accountView').value = 'all';
  if (filter !== 'all') { const p = store.profiles.find(p => p.platform === filter); if (p) store.select(p.id); }
  layout.setRegion('profiles', true); drawers.profiles = window.innerWidth < 760; saveLayout(); render();
});
$('#search').addEventListener('input', renderProfiles);
$('#accountView').addEventListener('change', renderProfiles);
$('#accountSort').addEventListener('change', renderProfiles);
$('#switchSearch').addEventListener('input', renderSwitchList);
$('#tabs').addEventListener('click', e => { const close = e.target.closest('[data-close-tab]'), tab = e.target.closest('[data-tab]'); if (close) store.closeTab(close.dataset.closeTab); else if (tab) store.selectTab(tab.dataset.tab); else return; renderTabs(); renderViewport(); });
$('#addTab').addEventListener('click', () => { store.addTab(); renderTabs(); });
$('#scenario').addEventListener('change', e => { store.setState(e.target.value); render(); });
$('#viewport').addEventListener('input', e => { if (e.target.id === 'draft') store.active.draft = e.target.value; });
document.addEventListener('click', e => {
  const close = e.target.closest('[data-close]'); if (close) document.getElementById(close.dataset.close).close();
  const action = e.target.closest('[data-action]'); if (!action) return;
  switch (action.dataset.action) {
    case 'edit': openEditor(); break;
    case 'add': openAdd(); break;
    case 'state': store.setState(action.dataset.state); render(); break;
    case 'reset-login': store.setState(catalog[store.active.platform].start); render(); break;
    case 'notify': notify(action.dataset.message); break;
  }
});
$('#editForm').addEventListener('submit', e => {
  e.preventDefault();
  const patch = {};
  for (const key of ['name','proxy','template','timezone','language','webrtc','canvas','notes']) patch[key] = $('#edit' + key[0].toUpperCase() + key.slice(1)).value.trim();
  try { store.updateConfig(patch); $('#editDialog').close(); render(); notify('演示配置已保存 · 尚未写入真实档案'); } catch (error) { $('#editError').textContent = error.message; }
});
$('#addForm').addEventListener('submit', e => {
  e.preventDefault();
  const config = {};
  for (const key of ['proxy', 'template', 'timezone', 'language', 'webrtc', 'canvas']) config[key] = $('#add' + key[0].toUpperCase() + key.slice(1)).value.trim();
  try { store.addProfile($('#addName').value, $('#addPlatform').value, config); filter = 'all'; $('#search').value = ''; $('#accountView').value = 'all'; $('#addDialog').close(); drawers.profiles = false; render(); notify('演示档案已创建 · 已应用所选环境配置'); } catch (error) { $('#addError').textContent = error.message; }
});
$('#newProfile').addEventListener('click', () => openAdd()); $('#addAccount').addEventListener('click', () => openAdd());
$('#switchAdd').addEventListener('click', () => { $('#switchDialog').close(); openAdd(); });
$('#addProxy').addEventListener('change', () => { const proxy = proxyChoices[$('#addProxy').value]; $('#addTimezone').value = proxy.zone; $('#addLanguage').value = proxy.language; updateAddSummary(); });
$('#addTemplate').addEventListener('change', updateAddSummary);
$('#sources').addEventListener('click', () => $('#sourceDialog').showModal());
$('#hideInspector').addEventListener('click', () => hideRegion('inspector'));
$('#showInspector').addEventListener('click', () => showPanel('inspector'));
$('#profileMenu').addEventListener('click', () => {
  if (window.innerWidth < 760) { if (drawers.profiles) hideRegion('profiles'); else showPanel('profiles'); }
  else if (layout.visible('profiles')) hideRegion('profiles'); else showPanel('profiles');
});
$('#refresh').addEventListener('click', () => { renderViewport(); notify('已刷新演示视图 · 登录状态仍由场景选择器控制'); });
$('#home').addEventListener('click', () => { store.selectTab(store.active.tabs[0].id); renderTabs(); renderViewport(); });
function saveLayout() {
  try { localStorage.setItem(storageKey, JSON.stringify(layout.snapshot())); storageAvailable = true; }
  catch { storageAvailable = false; }
}
function applyLayout() {
  const columns = layout.columns(window.innerWidth), root = document.documentElement;
  const mapping = { titlebar: '.titlebar', header: '.header', services: '#servicesPanel', profiles: '#profilesPanel', inspector: '#inspectorPanel', tabs: '.tabs-bar', address: '.address-row', session: '.session-bar', footer: '.workspace-footer' };
  for (const [key, selector] of Object.entries(mapping)) {
    const drawer = key === 'profiles' ? window.innerWidth < 760 : key === 'inspector' ? window.innerWidth < 1120 : false;
    $(selector).id ||= `region-${key}`;
    $(selector).hidden = !layout.visible(key) || (drawer && !drawers[key]);
    const checkbox = $(`[data-region="${key}"]`);
    if (checkbox) checkbox.checked = layout.regions[key];
  }
  root.style.setProperty('--titlebar-size', layout.visible('titlebar') ? '28px' : '0px');
  root.style.setProperty('--header-size', layout.visible('header') ? '60px' : '0px');
  root.style.setProperty('--rail-size', `${columns.rail}px`);
  root.style.setProperty('--profiles-size', `${columns.profiles}px`);
  root.style.setProperty('--inspector-size', `${columns.inspector}px`);
  root.style.setProperty('--profiles-divider', columns.profiles ? '6px' : '0px');
  root.style.setProperty('--inspector-divider', columns.inspector ? '6px' : '0px');
  root.style.setProperty('--drawer-top', `${(layout.visible('titlebar') ? 28 : 0) + (layout.visible('header') ? 60 : 0)}px`);
  document.body.classList.toggle('focus-mode', layout.focus);
  document.body.classList.toggle('footer-hidden', !layout.visible('footer'));
  document.body.classList.toggle('compact-accounts', layout.density === 'compact');
  document.body.classList.toggle('profiles-drawer', drawers.profiles && window.innerWidth < 760 && layout.visible('profiles'));
  document.body.classList.toggle('inspector-drawer', drawers.inspector && window.innerWidth < 1120 && layout.visible('inspector'));
  for (const panel of ['profiles', 'inspector']) {
    $('#' + panel + 'Resize').hidden = !columns[panel];
    $('#' + panel + 'Resize').setAttribute('aria-valuenow', String(columns[panel] || layout.widths[panel]));
    $('#' + panel + 'Width').value = layout.widths[panel];
    $('#' + panel + 'WidthValue').textContent = `${layout.widths[panel]} px`;
  }
  $('#accountDensity').value = layout.density;
  $('#focusMode').textContent = layout.focus ? '↙ 退出专注' : '⤢ 专注';
  $('#focusMode').setAttribute('aria-pressed', String(layout.focus));
  $('#layoutFocus').textContent = layout.focus ? '↙ 退出专注模式' : '⤢ 进入专注模式';
  $('#profileMenu').setAttribute('aria-expanded', String(!$('#profilesPanel').hidden));
  $('#showInspector').setAttribute('aria-expanded', String(!$('#inspectorPanel').hidden));
  $('#layoutStorageStatus').textContent = storageAvailable ? '仅记住区域显示、面板宽度和列表密度；不保存账号数据。' : '本机存储不可用；布局仅在本次页面中保留。';
}
function hideRegion(key) {
  layout.setRegion(key, false);
  if (Object.hasOwn(drawers, key)) drawers[key] = false;
  saveLayout(); applyLayout(); $('#layoutSettings').focus();
}
function showPanel(key) {
  layout.setRegion(key, true); drawers[key] = true;
  const other = key === 'profiles' ? 'inspector' : 'profiles'; drawers[other] = false;
  saveLayout(); applyLayout();
}
function toggleFocus() {
  layout.focus = !layout.focus;
  drawers.profiles = false; drawers.inspector = false;
  applyLayout();
}
function openServiceLibrary() {
  $('#serviceSearch').value = ''; $('#customServiceForm').reset(); $('#customServiceError').textContent = '';
  renderServiceLibrary(); $('#serviceDialog').showModal();
}
function renderServiceLibrary() {
  const query = $('#serviceSearch').value.toLocaleLowerCase();
  $('#serviceCatalog').innerHTML = Object.entries(catalog).filter(([, p]) => `${p.name} ${p.url}`.toLocaleLowerCase().includes(query)).map(([key, p]) => `<article class="service-card">${mark(key)}<div><h3>${escape(p.name)}</h3><p>${escape(new URL(p.url).hostname)}</p><small>${store.profiles.filter(profile => profile.platform === key).length} 个档案 · ${p.custom ? '自定义网站' : '已添加平台'}</small></div><button class="button" data-add-service-account="${key}" aria-label="添加 ${escape(p.name)} 账号">＋ 账号</button></article>`).join('') || '<p class="empty">没有匹配的平台，可在下方添加自定义网站。</p>';
}
function initializeLayout() {
  $('#regionOptions').innerHTML = Object.entries(regionLabels).map(([key, label]) => `<label class="region-option"><span>${label}</span><input type="checkbox" data-region="${key}" aria-label="显示${label}" aria-controls="${({services:'servicesPanel', profiles:'profilesPanel', inspector:'inspectorPanel'})[key] || `region-${key}`}"></label>`).join('');
  $('#regionOptions').addEventListener('change', e => {
    const key = e.target.dataset.region; if (!key) return;
    layout.setRegion(key, e.target.checked);
    if (Object.hasOwn(drawers, key)) drawers[key] = e.target.checked;
    saveLayout(); applyLayout();
  });
  document.addEventListener('click', e => {
    const button = e.target.closest('[data-hide-region]'); if (button) hideRegion(button.dataset.hideRegion);
  });
  $('#layoutSettings').addEventListener('click', () => { applyLayout(); $('#layoutDialog').showModal(); });
  $('#focusMode').addEventListener('click', toggleFocus);
  $('#layoutFocus').addEventListener('click', () => { $('#layoutDialog').close(); toggleFocus(); });
  $('#layoutReset').addEventListener('click', () => { layout.reset(); drawers.profiles = false; drawers.inspector = false; saveLayout(); applyLayout(); notify('已恢复默认布局'); });
  $('#accountDensity').addEventListener('change', e => { layout.density = e.target.value; saveLayout(); applyLayout(); });
  $('#quickAccounts').addEventListener('click', () => { $('#switchSearch').value = ''; renderSwitchList(); $('#switchDialog').showModal(); });
  $('#addService').addEventListener('click', openServiceLibrary);
  $('#serviceSearch').addEventListener('input', renderServiceLibrary);
  $('#serviceCatalog').addEventListener('click', e => {
    const button = e.target.closest('[data-add-service-account]'); if (!button) return;
    $('#serviceDialog').close(); openAdd(button.dataset.addServiceAccount);
  });
  $('#customServiceForm').addEventListener('submit', e => {
    e.preventDefault();
    try {
      const key = store.addService($('#customServiceName').value, $('#customServiceUrl').value);
      renderServices(); $('#serviceDialog').close(); openAdd(key);
    } catch (error) { $('#customServiceError').textContent = error.message; }
  });
  for (const panel of ['profiles', 'inspector']) {
    const handle = $('#' + panel + 'Resize'), [min, max, initial] = panelLimits[panel];
    let drag;
    const resize = width => { layout.resize(panel, width); saveLayout(); applyLayout(); };
    $('#' + panel + 'Width').addEventListener('input', e => resize(Number(e.target.value)));
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault(); handle.focus(); handle.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, width: layout.columns(window.innerWidth)[panel] };
      document.body.classList.add('is-resizing');
    });
    handle.addEventListener('pointermove', e => {
      if (drag) { const delta = (e.clientX - drag.x) * (panel === 'profiles' ? 1 : -1); layout.resize(panel, drag.width + delta); applyLayout(); }
    });
    const stop = () => { if (!drag) return; drag = undefined; document.body.classList.remove('is-resizing'); saveLayout(); };
    handle.addEventListener('pointerup', stop); handle.addEventListener('pointercancel', stop); handle.addEventListener('lostpointercapture', stop);
    handle.addEventListener('dblclick', () => resize(initial));
    handle.addEventListener('keydown', e => {
      const direction = panel === 'profiles' ? 1 : -1, amount = e.shiftKey ? 40 : 16;
      const values = { ArrowLeft: layout.columns(window.innerWidth)[panel] - amount * direction, ArrowRight: layout.columns(window.innerWidth)[panel] + amount * direction, Home: min, End: max };
      if (Object.hasOwn(values, e.key)) { e.preventDefault(); resize(values[e.key]); }
    });
  }
  document.addEventListener('keydown', e => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') {
      if (layout.focus) { e.preventDefault(); toggleFocus(); }
      else { drawers.profiles = false; drawers.inspector = false; applyLayout(); }
    }
  });
  window.addEventListener('resize', () => { drawers.profiles = false; drawers.inspector = false; applyLayout(); });
  new ResizeObserver(entries => {
    const { width, height } = entries[0].contentRect;
    $('#viewSize').textContent = `${Math.round(width)} × ${Math.round(height)}`;
  }).observe($('#viewport'));
}
initializeLayout();
render();
