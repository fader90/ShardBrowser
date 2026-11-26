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
export function initialProfiles() {
  return [
    { id: "wa-us", name: "北美 · 客户服务", platform: "whatsapp", proxy: "us", template: "windows", state: "connected", unread: 3, timezone: "America/Los_Angeles", language: "en-US", webrtc: "auto", canvas: "auto", notes: "北美零售业务 · 日常客户沟通" },
    { id: "fb-de", name: "欧洲 · 品牌运营", platform: "facebook", proxy: "de", template: "mac", state: "login", unread: 0, timezone: "Europe/Berlin", language: "de-DE", webrtc: "tcp_only", canvas: "auto", notes: "品牌主页与商务工具" },
    { id: "tg-hk", name: "香港 · 社群运营", platform: "telegram", proxy: "hk", template: "windows", state: "qr", unread: 0, timezone: "Asia/Hong_Kong", language: "zh-HK", webrtc: "block", canvas: "auto", notes: "社群服务 · Telegram WebK" },
    { id: "wa-b", name: "备用 · 客户服务", platform: "whatsapp", proxy: "direct", template: "windows", state: "unknown", unread: 0, timezone: "Asia/Shanghai", language: "zh-CN", webrtc: "auto", canvas: "real", notes: "新环境 · 尚未确认登录" },
  ].map(p => ({ ...p, tabs: [{ id: `${p.id}-home`, title: platforms[p.platform].name, url: platforms[p.platform].url }], activeTab: `${p.id}-home`, draft: "" }));
}
export class Workspace {
  constructor() { this.profiles = initialProfiles(); this.activeId = this.profiles[0].id; this.sequence = 0; }
  get active() { return this.profiles.find(p => p.id === this.activeId); }
  select(id) {
    if (!this.profiles.some(p => p.id === id)) throw new Error("档案不存在");
    this.activeId = id; return this.active;
  }
  setState(state) {
    if (!platforms[this.active.platform].states.includes(state)) throw new Error("该平台不支持此演示状态");
    this.active.state = state;
  }
  addProfile(name, platform) {
    if (!platforms[platform] || !name.trim()) throw new Error("请填写档案名称与平台");
    const id = `demo-${++this.sequence}`;
    const p = { ...initialProfiles()[0], id, name: name.trim(), platform, state: platforms[platform].start, proxy: "direct", timezone: "Asia/Shanghai", language: "zh-CN", unread: 0, notes: "", draft: "", tabs: [{ id: `${id}-home`, title: platforms[platform].name, url: platforms[platform].url }], activeTab: `${id}-home` };
    this.profiles.push(p); this.activeId = id; return p;
  }
  addTab() {
    const p = this.active, service = platforms[p.platform];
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
    if (Object.keys(patch).some(k => !["name", "notes", "proxy", "template", "timezone", "language", "webrtc", "canvas"].includes(k))) throw new Error("不支持的配置字段");
    if (patch.name !== undefined && !patch.name.trim()) throw new Error("档案名称不能为空");
    if (patch.proxy !== undefined && !proxyChoices[patch.proxy]) throw new Error("代理不存在");
    if (patch.template !== undefined && !templates[patch.template]) throw new Error("指纹模板不存在");
    if (patch.webrtc !== undefined && !["auto", "tcp_only", "block"].includes(patch.webrtc)) throw new Error("WebRTC 设置无效");
    if (patch.canvas !== undefined && !["auto", "real"].includes(patch.canvas)) throw new Error("Canvas 设置无效");
    if (patch.timezone !== undefined) {
      try { new Intl.DateTimeFormat("en", { timeZone: patch.timezone }).format(); } catch { throw new Error("请输入有效的 IANA 时区"); }
    }
    if (patch.language !== undefined) {
      try { if (!patch.language) throw new Error(); Intl.getCanonicalLocales(patch.language); } catch { throw new Error("请输入有效的语言标记"); }
    }
    Object.assign(p, patch);
  }
}
