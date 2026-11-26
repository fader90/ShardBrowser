# 独立预览分支实施台账

更新：2026-11-27（Asia/Shanghai）。

原项目 `/Users/macbock/Downloads/ShardX` 保留在 `codex/server-192-168-9-22`，原 HEAD 为 `7102b89`。新增代码位于 `/Users/macbock/Downloads/ShardBrowser-single-window`，分支 `codex/single-window-profile-workspace`。原有 HTML 原型、布局调整和调研通过 `5f371ca` 保存，此提交也是本轮代码回退检查点。

## 已落地与验收范围

| 功能 | 实施与入口 | 本轮证据 |
| --- | --- | --- |
| 真实账号工作台 | `ShardBrowser/src/pages/workspace/`；连接原档案、代理、指纹 store | DOM 测试验证 A/B 切换、过期详情拒绝、配置加载 |
| 完整配置 | 同文档原生 dialog 复用原 InlineEditor；含原代理/指纹/扩展配置 | DOM 测试验证真实表单渲染、原绑定和焦点恢复 |
| 原功能入口 | 浏览器、代理、指纹、扩展、书签、回收站、更新记录、设置原页面继续可达 | 工作台导航沿用原路由；DOM 验证代理入口 |
| 布局 | 五个工作台外围区域独立收起；账号/配置栏拖动和键盘调整；专注与 Escape 恢复；隐藏后可切账号 | 状态单测、DOM 测试；布局存储不写账号或插件内容 |
| 配置保存保真 | 基于原配置合并；保留未展示字段、绑定、平台版本、历史启动时间、噪声种子与自定义噪声参数 | 配置回归 6 项；基线可重现字段丢失 |
| 编辑并发 | 过期加载与取消后响应失效；旧保存结束不关闭新草稿 | 真实 store 并发测试 2 项 |
| 新旧版隔离 | identifier `com.niuniu.launcher.singlewindow`；config/data/runtime 使用 `niuniu-single-window`；默认 API 40326；开发 1422/HMR1423 | Rust 目录重叠、符号链接和原配置保留测试；显式 API 端口保留 |
| 兼容回迁 | 已应用 `8f9fef5` 和 `302e1b7`，分别落成 `d326ef3`、`e7c125a` | 桌面 Rust、Node/Python/Rust SDK 回归 |
| 部署分型 | `scripts/lib/extension-variant.mjs` 静态解析配置，不执行设置文件；同步前验证三条路由及站点权限 | 正式 10 包检查通过；192 包误投 10 检查被拒绝 |
| 独立打包 | `scripts/package-single-window-preview.mjs`；显式插件输入、分型、平台；输出新目录并记录哈希，完成后恢复源码内打包资源 | macOS/Windows `--check` 均通过；macOS arm64 lan-10 已生成并实测独立预览 DMG，原生视口验收仍待完成 |

工作台配置摘要表示“已保存”，进程运行与平台登录分开；没有平台登录证据时显示未知。原生网页视口明确标为待接入。现有独立窗口启动/停止仍调用原实现。

## 原插件和服务保留

| 版本 | 翻译 / AI 默认地址 | 客户 / 聊天默认地址 | 本轮动作 |
| --- | --- | --- | --- |
| lan-10 | `http://10.0.0.22:8999` | `https://browser.88honpay.com` | 优先核对正式插件输入，不部署、不连接 |
| lan-192 | `http://192.168.9.22:18999` | `https://fjniu.88honpay.com` | 保留另一套地址；只作为分型防串测试 |

原插件业务源码与原服务端源码没有本轮修改。翻译、语音、AI、客户信息、客户搜索、聊天历史、备份、离线同步、热配置继续使用既有实现。192 项插件测试与 28 项本机临时双服务契约测试通过；测试不等于生产联网验收。10 段当前不在网络内，本轮未发起远端健康检查或部署。

正式输入按实际内容确认：原 `niuniu-extension/` 和 `niuniu-extension-1.7.93.zip` 为 10 分型 1.7.93；名字更高的 `niuniu-extension-1.7.93.3.zip` 实际为 192 分型。原 README 的混合说明不作为选择依据。原服务归档 1.6.49 与开发源码 1.6.50 分别保留，本轮不升级服务。

**既有档案导入的插件身份仍需验收。** 正式内置扩展 manifest 没有固定 `key`；加载路径变化后，扩展 ID 与存储绑定需要实机核验。本轮没有给原扩展补 key、重写 Preferences/LevelDB、复制活动用户数据或宣称本地队列已成功迁移。原安装与原档案原位保留，因此不会因本轮导入而改变原功能。新目录里的“沿用原插件设置”仅在实际档案仍读取同一扩展身份的条件下成立；跨目录/跨机存储迁移不在已验收项中。

## 原生单窗口阻塞与剩余实施顺序

当前仓库是 Tauri launcher 和 SDK，`launch.rs` 启动独立 Chromium 进程，`runtime.rs` 下载已编译内核。源码调查没有找到 patched Chromium 的 NSView/HWND child-view 创建、跨进程承载 ABI 或相应内核工程。`cdp.rs`/LiveView 是 CDP 画面传输及输入转发，并非原生视口。

本日续作已交付可运行的[原生承载探针及实测记录](native-host-probe-2026-11-27.md)：固定 `158.0.8127.36 / build 4`，在完整内核副本和全新 A/B 档案上实际观测到两个独立浏览器顶层窗口，另有一个诊断宿主。四次原生窗口激活、合成页面连续性和同源存储隔离通过；没有执行未落实 ABI 的视图挂载。源内核与插件哈希保持不变，三个测试进程正常退出。Windows x64 原生诊断程序已交叉编译，桌面运行尚待验证。当前仍不具备进入真实工作台视口接入的条件。

随后完成[macOS 功能修复与实机回归](macos-functional-validation-2026-11-27.md)：修复原生配置弹窗中的浮层、配置加载竞争、通知诊断空节点、空指纹绑定 ZIP 导出、未激活授权到期显示和失败测试进程清理。Rust 174 项、前端 76 项、原型模型 15 项通过；真实内核通知 E2E 另有 1 项通过。最终 macOS 包完成真实编辑、ZIP 导出/合并导入、未选档案保留、退出重开与本地 API Cookie/代理绑定回归；原生网页承载和真实业务账号继续单独待验收。

1. 取得与现有指纹内核一致的原生承载接口或可构建的内核源码；完成 macOS arm64 与 Windows x64 的两档案视图切换实验。
2. 验证同一顶层窗口、输入法/焦点、缩放、弹窗归属、下载/权限、扩展弹出页及崩溃恢复；保持每档案独立 user-data、代理和指纹。
3. 在停止并复制的测试档案上核验扩展 ID、连接凭据、自定义连接、账号绑定、离线队列和备份；决定可回退迁移方式后再开放既有状态迁移验收。
4. 接通真实网页视口和每档案标签生命周期；现有界面不使用 iframe/Canvas 替代验收。
5. 生成并实机验收两个平台预览安装包，再进入真实 Facebook/WhatsApp/Telegram 测试账号登录、消息、权限与数据隔离验收。Linux 暂缓。

以上是未完成的核心工作；当前代码不是最终单窗口浏览器。没有进行真实登录、生产服务联调或新旧安装同时运行验收。

## 复核入口

在本目录 `ShardBrowser` 下：

```sh
npm ci
npm run build:ui-kit
npx tsc --noEmit
npx vite build
npm run check:i18n
node --test scripts/tests/*.test.mjs scripts/tests/*.test.cjs ../docs/tests/*.test.mjs
npm run package:preview -- --variant lan-10 --platform macos --extension-source /Users/macbock/Downloads/ShardX/artifacts/archive/current/packages/extension/niuniu-extension --check
```

`--check` 只验证输入，不构建或部署；`--build` 才进入现有打包程序。输出位于新目录 `artifacts/preview/<variant>/<platform>/<timestamp>`，带 `PREVIEW-INPUTS.json`。尚未完成平台验收的包始终保留 pending 状态。

本轮完整命令、结果、代码归档、补丁和在副本验证的回退脚本位于 `artifacts/single-window-20261127/VERIFICATION.txt`。回退只用于经过哈希校验的源代码归档副本，不操作现有浏览器配置或业务数据。
