import { Workspace, platforms, stateLabels, templates, proxyChoices } from './single-window-model.mjs';
const store = new Workspace();
const $ = s => document.querySelector(s);
const escape = v => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let filter = 'all', toastTimer;
const mark = key => `<span class="service-mark ${key}" style="--service:${platforms[key].color}" aria-hidden="true">${platforms[key].mark}</span>`;
const row = (key, value, mono = false) => `<div class="kv"><dt>${key}</dt><dd${mono ? ' class="mono"' : ''}>${escape(value)}</dd></div>`;
function notify(text) {
  $('#notice').textContent = text; $('#notice').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#notice').hidden = true; }, 3000);
}
function renderProfiles() {
  const query = $('#search').value.toLocaleLowerCase();
  const profiles = store.profiles.filter(p => (filter === 'all' || p.platform === filter) && `${p.name} ${platforms[p.platform].name}`.toLocaleLowerCase().includes(query));
  $('#profiles').innerHTML = profiles.map(p => `<button class="profile${p.id === store.activeId ? ' active' : ''}" data-profile="${p.id}" aria-pressed="${p.id === store.activeId}">${mark(p.platform)}<span class="profile-copy"><strong>${escape(p.name)}</strong><small>${stateLabels[p.state]} · ${proxyChoices[p.proxy].name}</small></span>${p.unread ? `<span class="profile-count" aria-label="${p.unread} 条演示未读">${p.unread}</span>` : ''}</button>`).join('') || '<p class="empty">没有匹配的账号</p>';
  $('#profileCount').textContent = profiles.length;
  $('#profileHeading').textContent = filter === 'all' ? '全部账号' : platforms[filter].name;
  document.querySelectorAll('[data-filter]').forEach(b => { b.classList.toggle('active', b.dataset.filter === filter); b.setAttribute('aria-pressed', String(b.dataset.filter === filter)); });
}
function renderInspector() {
  const p = store.active, template = templates[p.template], proxy = proxyChoices[p.proxy];
  $('#inspectorContent').innerHTML = `
    <div class="identity-card"><span class="avatar">${escape(p.name.slice(0, 1))}</span><div><strong>${escape(p.name)}</strong><p>${platforms[p.platform].name} · 独立档案</p></div></div>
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
  const service = platforms[p.platform];
  const plans = {
    whatsapp: { title:'把客户沟通，留在这个窗口。', intro:'关联已有 WhatsApp 账号，继续处理消息。', steps:['在手机 WhatsApp 中打开「已关联设备」。','选择关联设备，并扫描官方网页显示的二维码。','完成关联后，回到当前档案继续工作。'] },
    telegram: { title:'你的社群，在同一个工作区。', intro:'使用 Telegram 官方 WebK 页面授权当前设备。', steps:['在已登录的 Telegram 客户端打开设备设置。','按官方页面提示扫描二维码并确认授权。','如果要求额外验证，继续在官方页面完成。'] },
    facebook: { title:'品牌运营，从一个账号开始。', intro:'在本档案的 Facebook 官方网页中完成登录。', steps:['打开 Facebook 官方登录页面。','按照页面提供的方式登录账号。','若出现双重验证或身份确认，保留原页面继续操作。'] },
  };
  let {title, intro, steps} = plans[p.platform];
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
  return `<div class="login-layout"><div><div class="eyebrow">${service.name.toUpperCase()} / ${stateLabels[p.state]}</div><h1>${title}</h1><p>${intro}</p><ol class="steps">${steps.map(s => `<li>${s}</li>`).join('')}</ol><div class="login-actions">${buttons}</div></div>${qr ? `<div class="qr-illustration"><span class="scan-glyph" aria-hidden="true">⌗</span><strong>${p.state === 'expired' ? '授权过期示意' : '扫码授权示意'}</strong><small>非二维码 · 不可扫码</small></div>` : '<div class="auth-illustration" aria-hidden="true">◇<small>官方页面完成验证</small></div>'}</div><div class="flow-foot">此处为流程示意。正式产品显示完整官方网页，并保留其弹窗、权限与登录步骤；不会用此卡片代替真实登录页面。</div>`;
}
function connectedContent(p) {
  if (p.platform === 'facebook') return `<div class="fb-dashboard"><div class="eyebrow">FACEBOOK / WORKSPACE PREVIEW</div><h1>品牌运营，各有归属。</h1><p>当前为「${escape(p.name)}」档案。主页、消息和商务工具在同一身份下使用；切换档案时保留各自的登录环境。</p><div class="metrics"><div class="metric"><span>主页动态 · 示例</span><strong>12</strong><small>待处理内容</small></div><div class="metric"><span>消息 · 示例</span><strong>8</strong><small>近期会话</small></div><div class="metric"><span>通知 · 示例</span><strong>3</strong><small>需要关注</small></div></div><div class="login-actions"><button class="button primary" data-action="notify" data-message="正式产品将在当前档案打开 Meta Business Suite；此处仅展示工作流。">商务工具入口示意 ↗</button><button class="button" data-action="edit">查看账号环境</button></div></div>`;
  const tg = p.platform === 'telegram';
  return `<div class="chat-layout"><aside class="chat-list" aria-label="演示会话列表"><div class="chat-list-label">${tg ? '社群与消息' : '近期会话'}<span>示例</span></div><div class="chat-item selected"><span class="avatar">${tg ? 'G' : 'AL'}</span><div><strong>${tg ? 'Growth Community' : 'Alex Lee'}</strong><p>${tg ? '欢迎加入我们的社群' : '请问今天可以发货吗？'}</p></div></div><div class="chat-item"><span class="avatar">MK</span><div><strong>Marketing Team</strong><p>明天的内容已准备好</p></div></div><div class="chat-item"><span class="avatar">JL</span><div><strong>Jamie Liu</strong><p>好的，谢谢！</p></div></div></aside><section class="conversation" aria-label="会话预览"><div class="conversation-head"><span class="status-dot"></span>${tg ? 'Growth Community' : 'Alex Lee'}<small>示例会话</small></div><div class="messages"><p class="day">今天 · 演示内容</p><div class="bubble">${tg ? '欢迎来到社群，新一周的活动已更新。' : '你好，请问这笔订单今天可以发货吗？'}<time>09:41</time></div><div class="bubble out">${tg ? '收到，我稍后会在这里同步进展。' : '可以的，我们会在发货后同步物流信息。'}<time>09:42 ✓✓</time></div><div class="bubble">${tg ? '好的，谢谢你的支持。' : '太好了，谢谢！'}<time>09:43</time></div></div><div class="composer"><input id="draft" aria-label="演示消息草稿" value="${escape(p.draft)}" placeholder="输入草稿，切换档案后仍保留…"><button class="button soft" data-action="notify" data-message="草稿已保留在本档案的演示内存中，未发送任何消息。">仅保留草稿</button></div></section></div>`;
}
function renderViewport() {
  const p = store.active, service = platforms[p.platform];
  $('#viewport').innerHTML = `<div class="service-page"><header class="platform-header"><div class="platform-brand">${mark(p.platform)}${service.name}<span style="font-weight:400;color:#6f8173">/ ${escape(p.name)}</span></div><span class="preview-tag">界面示意</span></header>${p.state === 'connected' ? connectedContent(p) : loginContent(p)}</div>`;
  $('#viewport').scrollTop = 0;
}
function render() {
  const p = store.active;
  renderProfiles(); renderTabs(); renderInspector(); renderViewport();
  $('#sessionStatus').textContent = `${stateLabels[p.state]} · 演示`;
  $('#sessionPlatform').textContent = platforms[p.platform].name;
  $('#statusDot').className = `status-dot ${p.state === 'connected' ? '' : p.state === 'offline' ? 'offline' : 'pending'}`;
  $('#scenario').innerHTML = platforms[p.platform].states.map(s => `<option value="${s}"${s === p.state ? ' selected' : ''}>${stateLabels[s]}</option>`).join('');
  $('#contextLabel').textContent = `${p.name} · ${proxyChoices[p.proxy].name}`;
}
function openEditor() {
  const p = store.active;
  $('#editProxy').innerHTML = Object.entries(proxyChoices).map(([id, v]) => `<option value="${id}">${v.name}</option>`).join('');
  $('#editTemplate').innerHTML = Object.entries(templates).map(([id, v]) => `<option value="${id}">${v.name}</option>`).join('');
  for (const key of ['name','proxy','template','timezone','language','webrtc','canvas','notes']) $('#edit' + key[0].toUpperCase() + key.slice(1)).value = p[key];
  $('#editError').textContent = ''; $('#editDialog').showModal();
}
function openAdd() { $('#addName').value = ''; $('#addError').textContent = ''; $('#addPlatform').value = filter === 'all' ? 'whatsapp' : filter; $('#addDialog').showModal(); }
$('#profiles').addEventListener('click', e => { const button = e.target.closest('[data-profile]'); if (button) { store.select(button.dataset.profile); document.body.classList.remove('profiles-open'); render(); } });
document.querySelectorAll('[data-filter]').forEach(button => button.addEventListener('click', () => { filter = button.dataset.filter; $('#search').value = ''; if (filter !== 'all') { const p = store.profiles.find(p => p.platform === filter); if (p) store.select(p.id); } render(); }));
$('#search').addEventListener('input', renderProfiles);
$('#tabs').addEventListener('click', e => { const close = e.target.closest('[data-close-tab]'), tab = e.target.closest('[data-tab]'); if (close) store.closeTab(close.dataset.closeTab); else if (tab) store.selectTab(tab.dataset.tab); else return; renderTabs(); renderViewport(); });
$('#addTab').addEventListener('click', () => { store.addTab(); renderTabs(); });
$('#scenario').addEventListener('change', e => { store.setState(e.target.value); render(); });
$('#viewport').addEventListener('input', e => { if (e.target.id === 'draft') store.active.draft = e.target.value; });
document.addEventListener('click', e => {
  const close = e.target.closest('[data-close]'); if (close) document.getElementById(close.dataset.close).close();
  const action = e.target.closest('[data-action]'); if (!action) return;
  switch (action.dataset.action) {
    case 'edit': openEditor(); break;
    case 'state': store.setState(action.dataset.state); render(); break;
    case 'reset-login': store.setState(platforms[store.active.platform].start); render(); break;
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
  e.preventDefault(); try { store.addProfile($('#addName').value, $('#addPlatform').value); filter = 'all'; $('#search').value = ''; $('#addDialog').close(); render(); } catch (error) { $('#addError').textContent = error.message; }
});
$('#newProfile').addEventListener('click', openAdd); $('#addAccount').addEventListener('click', openAdd);
$('#sources').addEventListener('click', () => $('#sourceDialog').showModal());
$('#hideInspector').addEventListener('click', () => { document.body.classList.add('inspector-hidden'); document.body.classList.remove('inspector-open'); });
$('#showInspector').addEventListener('click', () => { document.body.classList.remove('inspector-hidden'); document.body.classList.add('inspector-open'); });
$('#profileMenu').addEventListener('click', () => document.body.classList.toggle('profiles-open'));
$('#refresh').addEventListener('click', () => { renderViewport(); notify('已刷新演示视图 · 登录状态仍由场景选择器控制'); });
$('#home').addEventListener('click', () => { store.selectTab(store.active.tabs[0].id); renderTabs(); renderViewport(); });
render();
