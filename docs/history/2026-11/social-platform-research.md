# 社交账号工作台：资料核对与设计决定

核对日期：2026-11-26。对应分支：`codex/single-window-profile-workspace`。这是既有浏览器新版本的 UI / 登录工作流研究，不是重新实现社交平台客户端。

## 参考了什么，以及采用什么

| 一手来源 | 核实范围 | 页面采用的设计 |
| --- | --- | --- |
| [Ferdium 官方站](https://ferdium.org/) | 官方介绍服务集合、相同服务多个实例、工作区、休眠 | 左侧平台导航；同一平台可有多个档案；工作区按业务组织。没有把 Ferdium 当作指纹隔离实现。 |
| [Rambox 官方功能](https://rambox.app/features/) | Workspaces、Multi-login、独立会话设置 | 平台、账号档案、网页标签分层；账号旁显示状态，配置保持明确归属。没有照搬它的内核。 |
| [WhatsApp 官方设备关联帮助](https://faq.whatsapp.com/1317564962315842) | 页面响应 200，标题为设备关联；帮助正文依赖动态加载，此次抓取没有获得正文 | 将设备关联作为登录工作流入口。详细验证仍以当前官方网页为准。 |
| [WhatsApp 官方功能页](https://www.whatsapp.com/features) | 正文说明关联设备及主手机在注册、关联新设备中的作用 | “关联已有账号”，不是自建账号密码表单；正式产品显示官方 Web 页面。 |
| [WhatsApp Web](https://web.whatsapp.com/) | 官方入口可达；初始 HTML 是应用壳，不作为已登录证明 | 固定官方站点入口；二维码由官方 Web 页面产生。原型只有不可扫码的授权示意。 |
| [Facebook 双重验证帮助](https://www.facebook.com/help/148233965247823) | 响应 200，标题确认双重验证主题；动态正文未完整取得 | 预留“等待额外验证”，完整保留官方登录、二次确认及错误页面；不承诺每个账号相同流程。 |
| [Meta Passkeys 公告](https://about.fb.com/news/2025/06/introducing-passkeys-facebook/) | 正文：2025-06-18 公告起初面向移动设备；页面还含 2025-09-23 Messenger 更新 | 不将桌面网页登录固定为账号密码，也不据此承诺桌面嵌入内核支持所有 passkey 方式。系统认证与焦点是后续验收项。 |
| [Telegram 官方应用](https://telegram.org/apps) | 正文列出 WebA 与 WebK | 使用官方 WebK 入口，也给后续 WebA 兼容测试留位置。 |
| [Telegram 二维码授权文档](https://core.telegram.org/api/qr-login) | 正文说明授权令牌有效期、过期后重新生成、已登录客户端扫码确认、成功确认 | 独立展示待扫码、二维码过期、验证、已连接状态；过期不等于账号退出。该 API 文档用于理解流程，浏览器工作台不自行生成登录令牌。 |
| [Telegram FAQ](https://telegram.org/faq#q-how-does-2-step-verification-work) | 正文说明登录码与两步验证密码；登录码也可能发往已有 Telegram 会话 | 预留手机号 / 验证码 / 两步验证步骤，实际数据只在官方页面输入。 |

以上结论由官方网页正文与可见页面标题分别记录，动态帮助页的标题验证没有被当成完整正文阅读。请求状态和标题记录见 `single-window-validation/source-status.json`。没有对三个真实账号做登录实验。

## 页面布局

```
┌────────── 工作区 / 添加账号 / 调研与依据 ───────────────────────────┐
│ 平台导航 │ 账号档案        │ 当前档案的标签与地址栏    │ 档案与会话 │
│ 全部     │ WA · 北美客服   │ 官方平台网页 / 流程示意  │ 代理协议   │
│ WhatsApp │ WA · 备用客服   │                          │ 代理地址   │
│ Facebook │ FB · 品牌运营   │ 一个活动视口             │ 设备指纹   │
│ Telegram │ TG · 社群运营   │                          │ 区域与语言 │
└──────────┴─────────────────┴──────────────────────────┴────────────┘
```

平台用于筛选；一个账号条目绑定一个 profile；网页标签归属该 profile。新增同平台账号时创建独立 profile，不能只换平台图标并继续使用旧 Cookie。初期采用一个账号对应一个档案，正式版可在同一档案中开其他网站，但身份边界仍是 profile。

代理与指纹信息在右侧直接查看。宽屏常驻，窄屏用配置按钮打开同窗口抽屉；手机宽度通过底部账号列表按钮选择同平台的不同档案。页面既不新增顶层浏览器窗口，也不另开配置窗口。

## 三个平台不能共用一个假登录表单

| 平台 | 需要覆盖的流程 | 本次原型 |
| --- | --- | --- |
| Facebook | 官方登录 → 可能出现双重验证 / 身份确认 → 官方页面确认成功 | 登录、额外验证、主页示例、断线、未知状态 |
| WhatsApp | 官方 Web 的设备关联 → 确认 → 会话恢复；实际支持的其他关联方式随官方页面提供 | 待扫码、过期、额外验证、聊天示例、断线、未知状态 |
| Telegram | 官方 WebA / WebK；二维码 / 手机号方式、验证码、可能的两步验证 | 扫码、过期、手机号引导、额外验证、聊天示例、断线、未知状态 |

注意：上面的状态清单是工作台设计，不是各平台官方接口的固定状态枚举。运行中的浏览器进程并不能证明平台已登录。正式状态判定需要版本化的检测器、页面证据与检测时间，检测失败显示“未确认”；不能因断网、二维码过期、内核异常就清除会话。

## 操作语义

- **切换账号**：切换活动视图，保留档案标签、内存状态和输入草稿；不主动注销平台。
- **关闭网页标签**：只关闭该档案中的 target；当前原型保留最后一个标签。
- **关闭档案 / 停止浏览器**：停止对应 runtime，持久化数据保留，和平台注销区分。
- **重新登录**：正式版由官方页面要求或用户主动执行；原型按钮均标有“演示”，仅改变示意状态。
- **退出平台登录**：在该档案的官方页面完成；不把它映射成删除档案或清除全部浏览数据。
- **配置变更**：代理、UA / 指纹、扩展等保存后是否需重启应按现有能力明确提示；不伪装成已热生效。运行时检测必须显示“实测 / 未检测”的区别。

## 对接现有项目，不复制第二套配置系统

| 信息 / 操作 | 现有接口 / 模型 | 应用方式 |
| --- | --- | --- |
| 档案集合 | `profileList()` / `profile_list` | 列表只读当前分支隔离的档案存储 |
| 档案完整配置 | `profileGet(id)` / `profile_get`，`fromStored`、`ProfileForm` | 当前 profile id 变化时读取，丢弃过期请求响应，避免 A 的结果画进 B |
| 指纹编辑 | `profileSave(toStored(form, fingerprint))` / `profile_save` | 沿用 `_meta.rev` 并发版本检查；保存保留未编辑字段 |
| 代理绑定 | `profileBindProxy(profileId, proxyId)` / `profile_bind_proxy` | 代理来自现有 `proxyList()`；id / null 绑定，不写演示地址 |
| 代理管理与测试 | `proxySave`、`proxyFullTest`、`networkCheck` | 状态附带实测时间及 profile / proxy id；异步结果不得覆盖新绑定 |
| 模板 | `fingerprintList()`，`gpu_preset_id` | 使用完整模板 payload 与现有表单变换，避免只改设备标签、UA 却未改 GPU / 屏幕 |
| 进程 | `processList()` / `process_list` | 仅用于进程运行状态，和平台登录状态分开存储 |
| 平台标签 | 新增 UI 元数据，键为 `profileId` | 向后兼容：旧档案没有平台时显示“通用浏览器”，不强制迁移 |
| 网页标签 | 档案 id + Chromium target id | 运行时从浏览器确认，不把原型中的静态 tabs 数组当作真实网页列表 |

源码位置：`ShardBrowser/src/entities/profile/model/api.ts`、`model/form.ts`、`model/types.ts`、`lib/useProfile.tsx`；代理接口在 `ShardBrowser/src/entities/proxy/model/api.ts`。

## 单窗口架构与版本隔离

本次只修改设计原型与文档；没有启动 patched Chromium，也没有修改原程序或真实数据目录。Git worktree 只隔离代码，不自动隔离运行时数据。未来打包新版本时，应先独立 app identifier、config_root / data_root、API 端口和 runtime 路径；新旧版本不得并发写同一个 user-data-dir。现有 `store.rs` 仍使用原目录，尚未实现上述运行时隔离。

现有 `LiveView` 是 Canvas + CDP screencast，不等于原生嵌入。多进程 patched Chromium 原生窗口能否在 Tauri 中稳定承载，仍需每个平台实际验证；尤其不能将跨进程 reparent 当成已经具备的跨平台能力。普通系统 WebView、iframe 或换成未打补丁的 Chromium，都不是等价的指纹浏览器实现。

因此 UI 先稳定 profile / tab / viewport 适配接口，真实引擎接入另行完成可行性门槛：一个顶层窗口、同窗口登录弹窗、跨 profile 数据隔离、焦点 / 中文输入、DPI、复制粘贴、扩展、下载、文件选择、通知、媒体权限、音视频、WebRTC、崩溃恢复。无法通过时必须调整底层容器，不能交付靠隐藏多个窗口伪装出的单窗口模式。

## 原型如何看

打开 `single-window-demo.html`，可直接 file 打开，不依赖外部 JS / CSS；源码分为模板、CSS、UI 脚本和状态模型，通过 `node docs/build-single-window-demo.mjs` 生成完整 HTML。

1. 点击左侧 Facebook / WhatsApp / Telegram，中央切换平台，右侧切换档案信息。
2. 用中央上方“场景演示”选择待扫码、过期、验证、连接、断线或未知状态。
3. 给 WhatsApp 写草稿并新增标签，切去其他档案再切回；标签与草稿保留。
4. 编辑设备模板后查看 UA / GPU / 屏幕概要同步变化；无效时区提交会报错。
5. “添加账号”选择平台后进入对应起始登录场景；“调研与依据”可直接查看官方来源。

原型不发送消息，不进行网络登录，不存储密码 / 登录令牌，不在 localStorage 持久化演示数据。刷新会重置。聊天、未读、账号状态与所有设备字段均为示例，不代表真实账号或真实检测结果。
