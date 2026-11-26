# 单窗口多档案浏览工作台

## 目标

在一个桌面窗口里快速切换多个独立指纹档案和它们的网页标签；切换档案不创建新的顶层浏览器窗口，也不合并 Cookie、缓存、代理或指纹状态。旧版继续留在原分支，新版工作在 `codex/single-window-profile-workspace`。

## 当前实现线索

- 桌面控制台是 Tauri 2 + React，入口为 `ShardBrowser/src/app/App.tsx`。
- 档案列表与运行状态位于 `ShardBrowser/src/pages/browsers/index.tsx` 和 `ShardBrowser/src/widgets/ProfileTable/`。
- 现有实际浏览器由 Rust 启动逻辑作为独立 Chromium 进程创建：`ShardBrowser/src-tauri/src/launch.rs` 的 `launch_profile` / `launch_profile_synced`。
- `ShardBrowser/src/widgets/LiveView/LiveView.tsx` 通过 CDP screencast 将页面画面绘制到 Canvas，并通过 CDP 转发输入；它是远程预览，不是原生嵌入式浏览器。
- 每个档案拥有独立 user-data-dir；这应继续作为浏览器身份隔离的边界。

## 交互建议

1. 顶部为工作区栏：固定「全部档案」入口、最近使用档案，以及当前档案下的网页标签。
2. 左侧为可折叠档案栏，显示名称、颜色、运行状态、代理地区；键盘 `Ctrl/Cmd+1..9` 切换档案。
3. 中央只有一个活动网页视口。点击另一档案后，当前视口解绑/隐藏，目标档案的活动页面接管同一区域；档案自己的标签组、滚动位置和地址栏状态保留。
4. 右侧详情面板常驻显示当前档案的代理、指纹模板、UA、屏幕/WebGL、Canvas 噪声、时区、语言和 WebRTC；紧凑窗口可折叠，不丢配置入口。
5. 切换前若页面有未保存输入，先保留原 WebContents 不销毁；档案恢复时回到原页面，而不是重新载入。

## 技术路线

### 第一阶段：原生嵌入可行性 Spike

目标形态是在 Tauri 主窗口中加入 Chromium 原生 child view：Rust 负责创建和定位原生视图，切换档案时把活动视图放入同一内容矩形，隐藏/停放非活动视图，不显示额外顶层浏览器窗口。每个档案仍沿用独立 Chromium 进程和 user-data-dir，最大程度复用指纹补丁、代理和现有 profile 生命周期。

这不是 Tauri 的普通 WebView 配置即可完成的改动：Tauri 的 WebView 不等于项目的 patched Chromium。先在 macOS、Windows、Linux 各做一个最小 attach/reparent spike，验证焦点、DPI/缩放、拖放、弹窗、下载、崩溃和窗口 resize；确认 native hosting 可维护后再进入产品实现。LiveView Canvas 可用于交互原型或短期操作预览，但其视频帧延迟、CDP 输入语义及浏览器原生 UI 缺失，不应作为正式网页视口的默认方案。

### 候选：单活动顶层窗口

若跨平台原生嵌入成本过高，备选为复用一个可见 Chromium 顶层窗口并逐次切换 active profile 进程（非活动进程隐藏或最小化）。这更容易保留原生页面渲染，但多进程 window visibility、OS taskbar/Dock 和窗口重绑需要专项验证；若桌面系统仍暴露多个窗口，则不满足需求。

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
- 交互原型：`docs/single-window-demo.html`（可直接在浏览器打开；交互数据为静态演示数据）。

## 原型边界

该原型演示档案/网页两级切换与单视口布局，不启动真实 Chromium，也不验证指纹隔离。真实产品实施前必须完成原生视图嵌入 Spike 与多档案隔离验证。
