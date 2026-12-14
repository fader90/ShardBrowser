# 当前安装包与产物目录

核对日期：2026-12-14。桌面 **2.1.71** / 插件 **1.8.15** / 提醒桥 **1.2.3**。

| 平台 | 当前分发目录 |
| --- | --- |
| Windows x64 | [2.1.71](../artifacts/current/packages/windows/2.1.71/) |
| macOS arm64 | [2.1.71](../artifacts/current/packages/macos/2.1.71/) |
| 插件 local-9000 | [1.8.15](../artifacts/current/packages/extension/1.8.15-local-9000/) |
| 服务端 | [1.6.63 local-9000](../artifacts/current/packages/services/ai-docker/README.md) |

[本次发布验证](../artifacts/current/formal-plugin-1813-release-20261207/VERIFICATION.txt)记录准确命令、包 SHA256、版本字段、嵌入文件及回滚结果。
Windows 和 macOS 各只保留一个正式版本目录；本轮 `2.1.70` 原文件已独立备份，不再作为当前分发入口。
用户配置、账号登录、源码既有改动、Git 历史和共享编译缓存均保留；此前旧文件仍按用户要求留在废纸篓：

`/Users/macbock/.Trash/ShardBrowser-archives/2026-12-03-dual-latest-only-132431`

## 2026-12-14 桌面 2.1.71 / 插件 1.8.15 正式双端重打包

正式包已升级为桌面 `2.1.71`，内嵌插件 `1.8.15`，提醒桥 `1.2.3`。修复插件失效提示直接调用 `window.location.reload()` 导致 WhatsApp 已登录页面整页刷新的路径；页面失效时改为显示提示，不自动重载或提供整页刷新按钮。账号页面仅在会话结束后建议重新打开。

Windows EXE/ZIP 和 macOS arm64 DMG 已重新构建。插件运行时文件在双端归档、资源目录和可执行文件嵌入内容中逐项核对，双端来源及前端产物哈希一致。Windows PE/ZIP CRC 与 SHA256、DMG 校验/挂载、arm64、签名、351 项固定内核锁检查通过。回归测试 188 项通过、1 项 Windows 专用测试在 macOS 跳过。

macOS 使用 ad-hoc 签名，未做 Apple 公证。本轮通过源码回归和打包核验，没有在 Windows 虚拟机登录账号实测，也没有宣称长期卡顿/刷新现场验收完成。验证记录与独立回滚副本见 `artifacts/current/formal-plugin-1815-reload-fix-20261214/VERIFICATION.txt`；替换前正式包及版本文件备份位于 `~/.codex/backups/ShardBrowser/formal-plugin-1815-reload-fix-20261214`。

## 2026-12-07 桌面 2.1.70 / 插件 1.8.13 正式双端发布

按用户追加要求，桌面版本从 `2.1.69` 升为 `2.1.70`，同步 npm、npm lock、Cargo、Cargo lock 和 Tauri 版本字段。
Windows EXE/ZIP 与 macOS arm64 DMG 已重新构建，使用正式 `2.1.70` 路径及包名。
包含插件 1.8.13 已有翻译、消息按钮布局、输入法、复制粘贴、滚动和提醒修复；本轮未增加其他业务功能改动。
发布 ZIP 中的 27 个运行时文件与双端嵌入内容逐字节一致；双端源码和前端产物哈希相同。

197 项回归通过，1 项 Windows 专用桌面集成测试在 macOS 跳过；20 种合成消息布局/两种缩放无按钮重叠。
Windows PE 文件/产品版本为 `2.1.70.0`，ZIP CRC/哈希通过；DMG、arm64、签名、351 项固定内核锁检查通过。
macOS 沿用 ad-hoc 签名，未做 Apple 公证。构建显式使用上一轮恢复且本轮重新验证的独立内核输入，未降低锁校验。

原包、五份版本配置和两份发布文档备份：
`~/.codex/backups/ShardBrowser/formal-plugin-1813-release-20261207`。
独立副本回滚恢复 `2.1.69` 原包/版本配置及原文档；正式目录保持 `2.1.70` 新包。
本轮未安装 Windows 虚拟机，未新增真实账号 GUI 或长期性能压力测试；下列历史验收待办没有因此自动关闭。

## 2026-12-04 正式包目录更新

最新滚动与地图修复包使用正式 `2.1.69` 目录及包名，EXE/DMG 字节与专项验证包一致。
目录与校验记录见 `artifacts/current/release-layout-20261204/VERIFICATION.txt`。
N95/N100 12/16GB 的15独立浏览器长期性能及客户原地图消息验收仍未完成；目录归档不改变上述验证边界。

旧分发目录清理记录：`artifacts/current/formal-only-cleanup-20261204/VERIFICATION.txt`。

## 2026-12-04 Windows 原生输入法修复正式重打包

正式目录仍为上表中的 `2.1.69`，已用包含原生窗口焦点/TSF 修复的 EXE、DMG 替换；插件保持 `1.8.12`、提醒桥保持 `1.2.3`。
本次精确包哈希、独立回滚副本及虚拟机验证见
`artifacts/current/formal-ime-release-20261204/VERIFICATION.txt`。
Windows 虚拟机已从正式安装路径启动新 EXE，两个原账号保持登录，完成系统拼音、账号/侧栏焦点切换、4809 字符原生复制粘贴和短时断网恢复测试。
macOS 完成 DMG 校验、只读挂载、架构/签名/内核锁及双端源码一致性验证；本轮未做 macOS 桌面交互验收。
滚动现场仍记录到瞬时长任务（首次测试最高 751 ms），不标记为“卡顿完全解决”；N95/N100 12/16GB、15 档案长期负载与外部新消息增量提醒仍待对应场景验收。
本次替换前正式包独立备份位于 `~/.codex/backups/ShardBrowser/formal-ime-release-20261204`；此前废纸篓内旧文件未移动。
重启回归另发现一个未通过项：账号仍登录，但账号一未自动从启动首页切换到已有 WhatsApp 页。本次已选回原页，问题证据保存在上述验证目录的 `restart-results.json`；当前包不标记为全部验收通过。

## 2026-12-05 滚动热点修复与回滚对照

本轮仅修改插件阅读位置捕获和滚动扫描路径，并同步双端嵌入源码：
`conversation-position.js` 合并滚动事件、减少重复几何读取；
`content.js` 在滚动期间延后缓存译文恢复和自动翻译扫描，保留联系人统计和停止滚动后的处理。
89 项回归测试、TypeScript 检查、前端构建通过。
Windows 两个已登录账号的运行时文件及实际加载脚本哈希已核对，配置和聊天数据保留，测试未发送消息。

1000 条消息/50 次滚动的确定性测试：同步几何读取从 50299 次降为 0，合并后为 6 次。
原生滚轮三轮回滚对照的 P95 帧间隔中位数从 46.755 ms 到 36.400 ms，
但后续双账号仍出现 135.695 ms 和 129.000 ms 的最长帧间隔。
因此仅确认插件热点修复，不确认滚动卡顿完全消除；虚拟列表内容/高度会随加载变化，不能将该对照视为固定数据集性能保证。

证据及独立副本回滚见
`artifacts/current/scroll-hotpath-20261205/VERIFICATION.txt`。
此处记录的是源码修复与热更新验证；正式 EXE/DMG 的重打包状态及精确哈希见下节。
Windows ARM 4 核/8 GB 的双账号验证不替代 N95/N100、12/16 GB、15 独立浏览器的实机长期验收。

## 2026-12-05 滚动修复正式双端重打包

桌面版本保持 `2.1.69`，插件 `1.8.12`，提醒桥 `1.2.3`。上表 Windows EXE/ZIP、
macOS arm64 DMG 已替换为包含本轮滚动热点修复的新构建；每个平台仍仅一个正式版本目录。
`conversation-position.js` 的 120ms 合并捕获及 `content.js` 的 `allowVisual` 滚动扫描分支
已核对打入两个平台，双端源码及前端文件哈希一致。

174 项回归通过，1 项 Windows 专用桌面集成测试在 macOS 跳过。双端 TypeScript/Vite/Rust
构建、Windows ZIP CRC/哈希、DMG 校验与只读挂载、macOS 架构/ad-hoc 签名/固定内核锁检查通过。
macOS 包沿用本地 ad-hoc 签名，未做 Apple 公证。
首次回归与依赖重装发生读文件竞态，错开后原测试通过，失败与重试日志均保留。

新包哈希、嵌入文件验证、独立副本回滚及发布记录：
`artifacts/current/formal-scroll-release-20261205/VERIFICATION.txt`。
替换前正式包备份：
`~/.codex/backups/ShardBrowser/formal-scroll-release-20261205`。
回滚已在独立副本验证，正式目录保留新包，账号、配置和此前工作区改动未回退。

此次仅重新构建并发布正式文件，未重新安装虚拟机，也未新增真实桌面长时滚动测试。
前节记载的残余长帧与 N95/N100、12/16GB、15 独立浏览器验收待办保持有效。

## 2026-12-07 最新插件修复正式双端重打包

Windows EXE/ZIP 和 macOS arm64 DMG 已使用最新插件重建并替换上表正式路径，
版本保持桌面 `2.1.69`、插件 `1.8.12`，每平台仅一个正式目录。
包含消息下拉菜单遮挡“译”按钮的独立操作行修复，也保留此前滚动、输入法和复制粘贴修复。
27 个插件运行时文件与修复插件 ZIP 逐字节相同；双端嵌入文件、源码及前端哈希已核对。

179 项回归通过，1 项 Windows 专用桌面集成测试在 macOS 跳过；
20 种合成消息布局在两种缩放下无按钮重叠，点击、键盘和原生菜单验证通过。
双端构建、ZIP 完整性、DMG 只读挂载、签名、架构及固定内核锁检查通过。
macOS 继续使用 ad-hoc 签名，未做 Apple 公证。

首次 DMG 构建发现默认内核输入缺少 255 个锁定资源，构建按预期停止。
随后从本轮备份的此前正式 DMG 提取内核到独立输入副本，验证锁文件完全相同，
保持原锁约束完成重打；没有修改缺失资源的原目录或降低校验要求。

详细命令、包哈希、失败与重试日志、回滚验证：
`artifacts/current/formal-plugin-release-20261207/VERIFICATION.txt`。
替换前正式包独立备份：
`~/.codex/backups/ShardBrowser/formal-plugin-release-20261207`。
回滚在独立副本上完成，正式目录保留新包，用户账号和配置未修改。
本轮未向 Windows 虚拟机安装新包，未新增真实账号 GUI 或长期性能验收。
