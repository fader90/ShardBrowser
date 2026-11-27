# 统一窗口外壳与 macOS 回归记录

日期：2026-11-27（Asia/Shanghai）

本轮把账号工作台和原有浏览器、代理、指纹、扩展、书签、更新日志、回收站、设置页面收进同一套桌面外壳。侧栏、顶部页面位置、授权状态、内容起点、主题切换和焦点样式由 `AppShell` 统一管理；页面仍保留各自的数据 store、表格、编辑器和原业务动作。

工作台不再绘制第二套管理导航。它保留账号栏、环境摘要、运行信息、布局设置和原独立窗口启动入口。账号选择及布局偏好移到 `pages/workspace/state.ts`：账号选择只驻留当前会话，布局字段继续写入原有布局键。页面切换前先保存当前滚动位置，返回工作台时恢复滚动位置。

工作台页内也不再叠加旧版 `Topbar`。标题、添加档案和完整环境设置统一收进工作区内容区的 `ws-toolbar`，与 `AppShell` 的面包屑、授权状态和标题栏形成单一层级；因此不会再同时出现旧定制头部和现有版本头部的突兀组合。

原生网页承载仍按探针实测结果显示“原生网页视口尚待接入”。本轮验证的是启动器 UI、统一外壳和已有配置编辑功能，不把 WKWebView、Canvas、CDP 或独立顶层浏览器窗口计入真实单窗口承载。

## 代码入口

- `ShardBrowser/src/widgets/AppShell/AppShell.tsx`：统一窗口外壳、页面位置、授权状态和滚动恢复。
- `ShardBrowser/src/widgets/AppShell/shell.css`：窄导航、顶部状态区、内容容器、响应式和焦点样式。
- `ShardBrowser/src/shared/model/navigation-items.ts`：工作台与旧页面共用的导航定义。
- `ShardBrowser/src/shared/ui/Topbar.tsx`：页面标题、搜索、操作按钮的统一头部。
- `ShardBrowser/src/pages/workspace/state.ts`：工作台布局和当前账号的会话状态。
- `ShardBrowser/src/pages/workspace/index.tsx` / `workspace.css`：统一页内工具栏；不再渲染旧版 `Topbar`。
- `ShardBrowser/scripts/tests/shell-webkit.fixture.tsx`：真实 macOS WKWebView 的统一外壳回归夹具。

## 验证结果

- TypeScript、Vite 生产构建和 1608 个中英文翻译键检查通过。
- 完整 Node 回归：93 项通过、1 项跳过、0 项失败。
- Rust `cargo test --lib`：176 项通过、3 项忽略、0 项失败。
- macOS WebKit：编辑器浮层与输入行为 8 项检查通过；统一外壳检查通过，覆盖 9 个页面、10 次管理页往返、100 次账号切换、主题切换和 760×600 窄窗口。
- 新 arm64 lan-10 预览包通过 DMG 校验、`codesign --verify --deep --strict` 和 `lipo -archs`；包状态仍为 `built-not-platform-accepted`。
- 真实预览应用启动后，通过统一侧栏完成“工作台 → 浏览器 → 代理 → 工作台”往返，窗口外壳、授权状态和工作台结构保持一致；退出后未保留测试进程。

上述预览包和人工操作记录属于前一阶段。本次页内工具栏与跨进程查询续验没有重新生成安装包；最新源码验证和回退记录见 `artifacts/single-window-launch-20261127/VERIFICATION.txt`。

macOS 原生网页承载、Windows 实机验收、插件身份与离线队列迁移、真实业务账号联调仍按原实施台账列为后续验收项。
