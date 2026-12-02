# macOS 功能修复与实机回归

日期：2026-11-27，Asia/Shanghai。基线提交：`83d8e6311018d453d690c25ca89a961bf3d57b27`。分支：`codex/single-window-profile-workspace`。

## 已修复的问题

| 问题与复现证据 | 修改与验证 |
| --- | --- |
| WebKit 原生配置 dialog 内的 CPU 下拉菜单、代理选择、放弃确认和保存失败提示被 body portal 遮挡，选项无法命中 | UI kit 增加 `getOverlayContainer`，浮层进入当前 dialog；Escape 消费默认行为并保护输入法组合事件。真实 WKWebView 的点击命中、草稿更新、确认、错误提示及焦点恢复通过 |
| 加载档案配置期间编辑窗口尚未锁定，账号切换可能与异步加载竞争 | 立即打开编辑窗口并显示加载状态；等待加载期间禁用账号切换；重复关闭确认被抑制；DOM 并发回归通过 |
| 通知诊断脚本引用 HTML 中不存在的四个状态节点，实际内核中报空节点异常 | 补齐节点并基于真实 HTML 测试；macOS 显示 Dock 投递信息；内部提醒扩展升级到 `1.2.1`，正式业务插件仍为 lan-10 `1.7.93` |
| 没有指纹库的新档案写入空 `gpu_preset_id`，选中配置 ZIP 导出报“配置或依赖 ID 无效” | 新保存将空代理/指纹库绑定写成 `null`；迁移在副本中兼容旧空串，保留内联指纹和严格 ID 校验；导出、校验、合并导入、恶意 ID 拒绝回归通过；真实应用导出和导入通过 |
| 未激活且无到期日时，顶部错误显示“永久授权” | 顶部和授权卡片共用到期显示逻辑；只有已验证、可启动的 active 授权显示永久；无效/撤销/离线过期等状态和有限到期日测试通过；实机显示“未激活 授权到期: —” |
| 通知 E2E 驱动失败时测试运行时提前结束，浏览器退出任务未完成 | 测试等待 Tracker 确认进程已退出，再断言驱动结果；以 `/usr/bin/false` 注入失败后确认测试浏览器退出，成功路径也确认无残留；原失败基线遗留的单个测试进程已按 PID 与完整参数核对后清理 |

修改涉及 `ShardBrowser/ui-kit/src/` 浮层组件、`src/pages/workspace`、配置序列化、授权显示、通知诊断资源与 Rust ZIP 迁移/测试清理；没有修改正式业务插件与原服务端源码。

## 验证结果

| 检查 | 实际结果 |
| --- | --- |
| Rust `cargo test --lib` | 174 passed，0 failed，3 ignored |
| `node --test scripts/tests/*.test.mjs scripts/tests/*.test.cjs` | 76 passed，0 failed，1 Windows 桌面测试 skipped |
| `node --test docs/tests/single-window-model.test.mjs` | 原型布局/模型 15 passed |
| TypeScript、UI kit 构建、Vite 生产构建 | 全部退出 0；保留既有大于 500 KB 的 chunk 提示 |
| i18n | 1624 keys，全部翻译与调用检查通过 |
| macOS 真实 WKWebView | 8 个行为检查通过；使用明确的测试 IPC 数据，只证明启动器界面行为 |
| 现有指纹内核通知 E2E | 1 passed；诊断 UI → 扩展 → 正式 HTTP handler → 内核原生模块；计数 3/4/0、会话过期恢复、服务断开、测试副本自动重载到 1.2.2 均通过 |
| 最终 DMG | 实际构建、只读挂载、复制安装、磁盘镜像校验和 `codesign --verify --deep --strict` 通过；架构 arm64 |
| 最终包实机编辑 | A/B 配置 CPU 4/8 独立；真实 CPU 下拉选择、中文备注读取和保存通过 |
| 最终包实机 ZIP | 实际导出两个旧空串绑定档案，ZIP 中绑定归一化、内联配置保留；预览 SHA-256 校验通过；合并恢复 A/B，第三个未选档案的配置文件哈希未变 |
| 本地 API | 认证后的配置 CRUD、代理绑定、Cookie 导入/导出隔离、回收站恢复通过；代理仅使用本地测试端点，没有将配置读写称为出口验证 |
| 退出与重开 | Cmd+Q 后核对真实进程已退出；重开显示三个测试档案和保存的环境数据；测试结束后保存完整测试状态并恢复预览数据基线 |
| 原安装与工作区 | 五个原安装/配置/内核文件 SHA-256 保持一致；实施前的 README 和两份未跟踪文档保持原哈希 |

本轮通知验证使用上一阶段的独立内核副本，固定 `158.0.8127.36 / build 4`，没有自动升级。原内核可执行文件 SHA-256：

```text
75ba13c6bc6e78d95878b29fab0d586a2a19ce29c155c369c82c50c6fe98ba29
```

## 最终预览包

```text
artifacts/preview/lan-10/macos/2026-11-26T19-28-19-762Z/niuniu-single-window-preview-lan-10_2.1.40_aarch64.dmg
SHA-256: 5e249b55db2c78f0b326a9d22cb5a56f810b7083b65fba2c9920d5a0c9866957
identifier: com.niuniu.launcher.singlewindow
version: 2.1.40
formal extension: lan-10 1.7.93
signing: ad-hoc; no notarization
```

包的实际源码输入、工作区补丁哈希及插件文件哈希保存在同目录 `PREVIEW-INPUTS.json`。构建缓存为独立 APFS 副本，打包后暂存的正式插件资源已恢复。预览包继续标记为 `built-not-platform-accepted`。

## 复现与证据

在仓库根目录运行；Node 20.19 或更高版本。本机默认 Homebrew Node 缺少动态库，实际验证使用缓存的 Node 24.22.3：

```sh
export PATH=/Users/macbock/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:$PATH
cd /Users/macbock/Downloads/ShardBrowser-single-window/ShardBrowser
npm --prefix ui-kit run build:lib
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build
node scripts/check-i18n.mjs
node --test scripts/tests/*.test.mjs scripts/tests/*.test.cjs ../docs/tests/single-window-model.test.mjs
cd src-tauri
NIUNIU_LICENSE_TEST_NODE=/Users/macbock/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node cargo test --lib
NIUNIU_E2E_NODE=/Users/macbock/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node \
NIUNIU_E2E_BROWSER=/Users/macbock/Downloads/ShardBrowser-single-window/artifacts/native-host-20261127/macos-observe-final/engine/niuniu.app/Contents/MacOS/ShardX \
cargo test --lib api::tests::browser_reminder_end_to_end_without_whatsapp -- --exact --ignored --nocapture
```

完整命令、输入、原始输出、退出码和副本回退记录保存在 `artifacts/macos-functional-20261127/VERIFICATION.txt`。该目录另含机器可读报告、基线与最终日志、最终包校验、通知截图、原生 UI 操作结果、源码归档和补丁。`ROLLBACK.sh` 只接受与交付哈希完全一致的解包副本；先校验全部文件，再恢复基线，且不会改动当前工作区或浏览器数据。

## 未验收项

当前通过的是上述 macOS 启动器、配置迁移和提醒链路。现有内核尚无经过验证的原生承载接口，工作台保持“原生网页视口尚待接入”。此前实测为两个独立浏览器顶层窗口及一个诊断宿主；本轮没有将 WKWebView 界面回归或 Dock 提醒等同于原生网页承载成功。

100 次真实单窗口 A/B 切换、完整中文输入法、缩放/崩溃恢复、真实代理出口与指纹运行时隔离、旧业务插件 ID/存储/离线队列迁移、测试账号业务联调及 Windows 实机验收仍待完成。此机预览未激活，实际启动入口正确显示授权不可用；未改变授权校验，也未将直接运行测试内核等同于预览档案启动验收。双端整体目标继续保持未完成。
