# 单窗口多档案浏览工作台

## 目标

在一个桌面窗口里快速切换多个独立指纹档案和它们的网页标签；切换档案不创建新的顶层浏览器窗口，也不合并 Cookie、缓存、代理或指纹状态。旧版继续留在原分支，新版工作在 `codex/single-window-profile-workspace`。

平台登录、会话模型、竞品布局和现有接口映射已补充到 [社交平台调研](social-platform-research.md)。调研覆盖 Facebook、WhatsApp、Telegram 官方资料及 Ferdium、Rambox；动态帮助页仅取得标题的部分已明确标注。

2026-11-27 已在独立目录接入 React 工作台、真实档案/代理/指纹读取与完整原编辑器，并实现独立 app identifier、config/data/runtime 和默认 API 端口。具体进度、功能对照、验证和原生承载阻塞见 [实施台账](single-window-implementation-2026-11-27.md)。HTML 原型继续保留。真实 Chromium 原生单窗口承载、桌面安装包验收和已有插件存储的跨目录迁移仍待完成。

## 当前实现线索

- 桌面控制台是 Tauri 2 + React，入口为 `ShardBrowser/src/app/App.tsx`。
- 档案列表与运行状态位于 `ShardBrowser/src/pages/browsers/index.tsx` 和 `ShardBrowser/src/widgets/ProfileTable/`。
- 现有实际浏览器由 Rust 启动逻辑作为独立 Chromium 进程创建：`ShardBrowser/src-tauri/src/launch.rs` 的 `launch_profile` / `launch_profile_synced`。
- `ShardBrowser/src/widgets/LiveView/LiveView.tsx` 通过 CDP screencast 将页面画面绘制到 Canvas，并通过 CDP 转发输入；它是远程预览，不是原生嵌入式浏览器。
- 每个档案拥有独立 user-data-dir；这应继续作为浏览器身份隔离的边界。

## 交互建议

1. 顶部为工作区栏、添加账号与资料入口；中央上方显示当前档案下的网页标签。
2. 左侧分为平台筛选和账号档案列表，显示名称、平台登录演示状态及代理地区。平台侧栏的「＋」打开应用库，可为现有平台新增独立账号或配置自定义 HTTPS 网站。账号列表支持搜索、未读/待处理筛选、排序及直接编辑。
3. 中央只有一个活动网页视口。点击另一档案后，当前视口解绑/隐藏，目标档案的活动页面接管同一区域；档案自己的标签组、滚动位置和地址栏状态保留。
4. 右侧详情面板显示当前档案的代理、指纹模板、UA、屏幕/WebGL、Canvas 噪声、时区、语言和 WebRTC。创建账号时先配置这些环境参数，再进入平台的登录流程。
5. 正式版切换前保留原页面实例与输入，档案恢复时回到原页面。当前原型已演示按档案保存内存草稿与标签，但没有真实 Chromium 页面实例。
6. 标题栏、顶部工作台、平台栏、账号栏、配置栏、标签栏、地址栏、演示状态栏和底部状态栏均可独立收起。右下角始终保留快速账号切换、专注模式和布局入口；专注模式让网页占满整个内容窗口，Esc 恢复进入前的区域显示和宽度。
7. 账号栏支持 190–420px、配置栏支持 240–440px；分隔线可拖拽、键盘调整和双击复位。实际可用空间不足时自动限制列宽，窄窗口使用抽屉。布局偏好仅保存区域、宽度和密度，使用版本化本机存储；读取损坏或禁用存储时仍保持页面可用。

## 本轮设计验收（2026-11-26）

| 用户批注 | 已实现交互 |
| --- | --- |
| 左侧缺少添加功能 | 平台栏「＋」→ 应用库 → 添加同平台账号 / 自定义网站 → 配置代理及指纹 → 登录引导 |
| 页面以外都要支持收起 | 九个区域独立开关；一键专注；Esc 或右下角入口恢复 |
| 账号区域需要调整和收起 | 拖动分隔线、方向键微调、双击复位、隐藏账号栏；隐藏后从快捷入口切换账号 |
| 内容不完整 | 补充创建前环境配置、配置摘要、列表筛选/排序/密度、直接编辑入口及布局记忆 |

自定义网站仅展示入口与档案配置流程，不加载实际网站；布局不会更改代理或指纹。演示账号、平台、草稿及会话状态均在刷新后重置，布局偏好独立保留。正式应用接入与真实隔离验收继续遵循后述技术路线。

## 技术路线

### 第一阶段：原生嵌入可行性 Spike

目标是在同一窗口提供原生 Chromium 活动视口，同时保留独立指纹、代理和用户数据边界。能否在现有 Tauri 壳中跨进程承载 patched Chromium 视图仍未验证，不能将原生窗口 reparent 等同于成熟的跨平台嵌入支持；是否需要内核集成或容器调整，由可行性实验决定。

这不是 Tauri 的普通 WebView 配置即可完成的改动：Tauri 的 WebView 不等于项目的 patched Chromium。先在 macOS、Windows、Linux 各做一个最小 attach/reparent spike，验证焦点、DPI/缩放、拖放、弹窗、下载、崩溃和窗口 resize；确认 native hosting 可维护后再进入产品实现。LiveView Canvas 可用于交互原型或短期操作预览，但其视频帧延迟、CDP 输入语义及浏览器原生 UI 缺失，不应作为正式网页视口的默认方案。

### 不计入验收的折中方案

把多进程顶层窗口隐藏或最小化，不等于真正的单窗口。该方式不作为最终方案；技术验证不通过时需要调整底层容器，而不是降低“一个窗口”的验收标准。

Tauri 2 WebviewWindow API 只编排 Tauri WebView 窗口，不会自动继承项目 patched Chromium 的指纹实现。普通 WebView 不作为此需求的浏览器引擎替代方案。

## 分阶段落地

1. **可行性验证**：制作原生 Chromium child-view spike；梳理 launch、窗口句柄、CDP target、窗口创建/关闭和新标签事件链；两个测试 profile 在同一窗口切换并验证 Cookie、Canvas/WebGL、UA、代理出口互相隔离。
2. **MVP**：档案侧栏、唯一活动原生视口、每档案独立标签状态、切换快捷键、活动/挂起状态与崩溃重连。
3. **回归与扩展**：Windows/macOS/Linux 窗口生命周期；下载、文件选择、权限、弹窗、扩展、多屏、缩放、关闭恢复；同步/CDP/API 仍针对各 profile id 工作。

## 验收标准

- 从档案 A 切到 B 时，系统桌面上始终只有一个 ShardX 浏览器窗口。
- A、B 的 Cookie/LocalStorage、UA、Canvas/WebGL 与代理出口独立，往返切换后页面状态可恢复。
- 切换不触发重新登录；标签打开/关闭、新窗口链接、下载和权限对话框行为有明确归属。
- 现有档案启动、独立窗口模式、API/MCP/CDP 和同步功能保持回归通过。

## 设计与实现资源

- 当前项目档案工作区：`ShardBrowser/src/pages/browsers/index.tsx`、`ShardBrowser/src/widgets/ProfileTable/`。
- 当前 LiveView：`ShardBrowser/src/widgets/LiveView/LiveView.tsx`、`ShardBrowser/src/widgets/FleetMonitor/FleetMonitor.tsx`。
- 档案配置类型：`ShardBrowser/src/entities/profile/model/types.ts` 的 `ProfileForm`；代理与模板选择通过现有 `proxy_id` / `gpu_preset_id` 保存。详情展示应直接从当前 profile/store 读取，不复制出一份独立配置源。
- Tauri 2 WebviewWindow 配置/构建参考：[Tauri Configuration](https://v2.tauri.app/reference/config/)、[WebviewWindow API](https://v2.tauri.app/reference/javascript/api/namespacewebviewwindow/)。
- Tauri 持久化 UI 偏好：[Store Plugin](https://v2.tauri.app/plugin/store/)；仅用于布局/最近档案等 launcher UI 状态，不存放浏览器 Cookie。
- 社交平台与设计资源：[social-platform-research.md](social-platform-research.md)；含官方链接、查证边界与产品设计矩阵。
- 交互原型：`docs/single-window-demo.html`（可直接在浏览器打开；样例数据支持内存修改，不连接实际账号）。

## 原型边界

该原型演示平台/档案/网页切换、登录场景、配置编辑与单视口布局，不启动真实 Chromium，也不验证真实指纹隔离。真实产品实施前必须完成原生视图嵌入 Spike、运行目录隔离与多档案隔离验证。
