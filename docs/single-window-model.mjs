export const platforms = {
  whatsapp: { name: "WhatsApp", mark: "W", color: "#247b58", url: "https://web.whatsapp.com/", start: "qr", states: ["qr", "expired", "verifying", "connected", "offline", "unknown"] },
  facebook: { name: "Facebook", mark: "f", color: "#356cc1", url: "https://www.facebook.com/", start: "login", states: ["login", "verifying", "connected", "offline", "unknown"] },
  telegram: { name: "Telegram", mark: "↗", color: "#2986ae", url: "https://web.telegram.org/k/", start: "qr", states: ["qr", "expired", "login", "verifying", "connected", "offline", "unknown"] },
};
export const stateLabels = { qr: "待扫码", expired: "二维码过期", login: "待登录", verifying: "等待额外验证", connected: "已连接", offline: "连接中断", unknown: "状态未确认" };
export const templates = {
  windows: { name: "Windows · RTX 3060", ua: "Windows NT 10.0 · Chrome 132", gpu: "NVIDIA GeForce RTX 3060", screen: "1920 × 1080", cpu: "8 核 / 16 GB" },
  mac: { name: "macOS · Apple M3", ua: "Macintosh · Chrome 132", gpu: "Apple M3", screen: "1512 × 982", cpu: "8 核 / 8 GB" },
  android: { name: "Android · Pixel 8", ua: "Android 14 · Chrome 132", gpu: "Mali-G715", screen: "412 × 915", cpu: "8 核 / 8 GB" },
};
export const proxyChoices = {
  us: { name: "US · 洛杉矶", address: "198.51.100.24:8080", protocol: "HTTP", zone: "America/Los_Angeles", language: "en-US" },
  de: { name: "DE · 法兰克福", address: "203.0.113.18:1080", protocol: "SOCKS5", zone: "Europe/Berlin", language: "de-DE" },
  hk: { name: "HK · 香港", address: "192.0.2.77:1080", protocol: "SOCKS5", zone: "Asia/Hong_Kong", language: "zh-HK" },
  direct: { name: "不绑定代理", address: "直连", protocol: "Direct", zone: "Asia/Shanghai", language: "zh-CN" },
};
function validateConfig(patch) {
  if (Object.keys(patch).some(k => !["name", "notes", "proxy", "template", "timezone", "language", "webrtc", "canvas"].includes(k))) throw new Error("不支持的配置字段");
  if (Object.values(patch).some(v => typeof v !== "string")) throw new Error("配置必须为文本");
  if (patch.name !== undefined && (!patch.name.trim() || patch.name.length > 50)) throw new Error("档案名称须为 1–50 个字符");
  if (patch.notes !== undefined && patch.notes.length > 500) throw new Error("备注最多 500 个字符");
  if (patch.proxy !== undefined && !Object.hasOwn(proxyChoices, patch.proxy)) throw new Error("代理不存在");
  if (patch.template !== undefined && !Object.hasOwn(templates, patch.template)) throw new Error("指纹模板不存在");
  if (patch.webrtc !== undefined && !["auto", "tcp_only", "block"].includes(patch.webrtc)) throw new Error("WebRTC 设置无效");
  if (patch.canvas !== undefined && !["auto", "real"].includes(patch.canvas)) throw new Error("Canvas 设置无效");
  if (patch.timezone !== undefined) {
    try { if (!patch.timezone) throw new Error(); new Intl.DateTimeFormat("en", { timeZone: patch.timezone }).format(); } catch { throw new Error("请输入有效的 IANA 时区"); }
  }
  if (patch.language !== undefined) {
    try { if (!patch.language) throw new Error(); Intl.getCanonicalLocales(patch.language); } catch { throw new Error("请输入有效的语言标记"); }
  }
}
export const regionLabels = {
  titlebar: "窗口标题栏", header: "顶部工作台", services: "平台侧栏", profiles: "账号档案",
  inspector: "代理与指纹", tabs: "标签栏", address: "地址工具栏", session: "演示状态栏", footer: "底部状态栏",
};
const defaultRegions = Object.fromEntries(Object.keys(regionLabels).map(k => [k, true]));
export const panelLimits = { profiles: [190, 420, 240], inspector: [240, 440, 288] };
export class Layout {
  constructor(saved) {
    this.regions = { ...defaultRegions };
    this.widths = { profiles: 240, inspector: 288 };
    this.density = "comfortable";
    this.focus = false;
    if (saved?.version !== 1) return;
    for (const key of Object.keys(this.regions)) if (typeof saved.regions?.[key] === "boolean") this.regions[key] = saved.regions[key];
    for (const key of Object.keys(this.widths)) if (Number.isFinite(saved.widths?.[key])) this.resize(key, saved.widths[key]);
    if (saved.density === "compact") this.density = "compact";
  }
  visible(key) {
    if (!Object.hasOwn(this.regions, key)) throw new Error("未知布局区域");
    return !this.focus && this.regions[key];
  }
  setRegion(key, visible) {
    if (!Object.hasOwn(this.regions, key) || typeof visible !== "boolean") throw new Error("布局设置无效");
    this.focus = false; this.regions[key] = visible;
  }
  resize(key, width) {
    if (!Object.hasOwn(panelLimits, key) || !Number.isFinite(width)) throw new Error("面板宽度无效");
    const [min, max] = panelLimits[key];
    this.widths[key] = Math.round(Math.min(max, Math.max(min, width)));
  }
  columns(viewport) {
    const rail = this.visible("services") ? 56 : 0;
    const p = this.visible("profiles") && viewport >= 760;
    const i = this.visible("inspector") && viewport >= 1120;
    let profiles = p ? this.widths.profiles : 0, inspector = i ? this.widths.inspector : 0;
    const budget = Math.max(0, viewport - rail - 320 - (p ? 6 : 0) - (i ? 6 : 0));
    if (i) inspector = Math.max(240, Math.min(inspector, budget - profiles));
    if (p) profiles = Math.max(190, Math.min(profiles, budget - inspector));
    return { rail, profiles, inspector };
  }
  snapshot() { return { version: 1, regions: { ...this.regions }, widths: { ...this.widths }, density: this.density }; }
  reset() { this.regions = { ...defaultRegions }; this.widths = { profiles: 240, inspector: 288 }; this.density = "comfortable"; this.focus = false; }
}
export function initialProfiles() {
  return [
    { id: "wa-us", name: "北美 · 客户服务", platform: "whatsapp", proxy: "us", template: "windows", state: "connected", unread: 3, timezone: "America/Los_Angeles", language: "en-US", webrtc: "auto", canvas: "auto", notes: "北美零售业务 · 日常客户沟通" },
    { id: "fb-de", name: "欧洲 · 品牌运营", platform: "facebook", proxy: "de", template: "mac", state: "login", unread: 0, timezone: "Europe/Berlin", language: "de-DE", webrtc: "tcp_only", canvas: "auto", notes: "品牌主页与商务工具" },
    { id: "tg-hk", name: "香港 · 社群运营", platform: "telegram", proxy: "hk", template: "windows", state: "qr", unread: 0, timezone: "Asia/Hong_Kong", language: "zh-HK", webrtc: "block", canvas: "auto", notes: "社群服务 · Telegram WebK" },
    { id: "wa-b", name: "备用 · 客户服务", platform: "whatsapp", proxy: "direct", template: "windows", state: "unknown", unread: 0, timezone: "Asia/Shanghai", language: "zh-CN", webrtc: "auto", canvas: "real", notes: "新环境 · 尚未确认登录" },
  ].map(p => ({ ...p, tabs: [{ id: `${p.id}-home`, title: platforms[p.platform].name, url: platforms[p.platform].url }], activeTab: `${p.id}-home`, draft: "" }));
}
export class Workspace {
  constructor() { this.platforms = structuredClone(platforms); this.profiles = initialProfiles(); this.activeId = this.profiles[0].id; this.sequence = 0; }
  get active() { return this.profiles.find(p => p.id === this.activeId); }
  select(id) {
    if (!this.profiles.some(p => p.id === id)) throw new Error("档案不存在");
    this.activeId = id; return this.active;
  }
  setState(state) {
    if (!this.platforms[this.active.platform].states.includes(state)) throw new Error("该平台不支持此演示状态");
    this.active.state = state;
  }
  addService(name, address) {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 30) throw new Error("平台名称须为 1–30 个字符");
    let url;
    try { url = new URL(address); } catch { throw new Error("请输入完整的 HTTPS 网址"); }
    if (url.protocol !== "https:" || !url.hostname.includes(".") || url.username || url.password) throw new Error("请使用无账号凭据的 HTTPS 网站地址");
    const existing = Object.entries(this.platforms).find(([, p]) => new URL(p.url).origin === url.origin);
    if (existing) throw new Error(`此网站已在「${existing[1].name}」中，请直接添加账号`);
    const id = `service-${++this.sequence}`;
    this.platforms[id] = { name: name.trim(), mark: name.trim().slice(0, 1).toUpperCase(), color: "#806d9e", url: url.href, start: "login", states: ["login", "verifying", "connected", "offline", "unknown"], custom: true };
    return id;
  }
  addProfile(name, platform, config = {}) {
    if (!Object.hasOwn(this.platforms, platform)) throw new Error("请选择平台");
    validateConfig({ ...config, name });
    const id = `demo-${++this.sequence}`;
    const service = this.platforms[platform];
    const p = { ...initialProfiles()[0], proxy: "direct", timezone: "Asia/Shanghai", language: "zh-CN", notes: "", ...config, id, name: name.trim(), platform, state: service.start, unread: 0, draft: "", tabs: [{ id: `${id}-home`, title: service.name, url: service.url }], activeTab: `${id}-home` };
    this.profiles.push(p); this.activeId = id; return p;
  }
  addTab() {
    const p = this.active, service = this.platforms[p.platform];
    const tab = { id: `tab-${++this.sequence}`, title: `${service.name} · 新标签`, url: service.url };
    p.tabs.push(tab); p.activeTab = tab.id; return tab;
  }
  selectTab(id) {
    if (!this.active.tabs.some(t => t.id === id)) throw new Error("标签不属于当前档案");
    this.active.activeTab = id;
  }
  closeTab(id) {
    const p = this.active, i = p.tabs.findIndex(t => t.id === id);
    if (i < 0) throw new Error("标签不存在");
    if (p.tabs.length === 1) return false;
    p.tabs.splice(i, 1);
    if (p.activeTab === id) p.activeTab = p.tabs[Math.min(i, p.tabs.length - 1)].id;
    return true;
  }
  updateConfig(patch) {
    const p = this.active;
    validateConfig(patch);
    Object.assign(p, patch);
  }
}
