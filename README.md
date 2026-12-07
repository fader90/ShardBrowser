# Niu-MōuMōu

单窗口多档案浏览器工作区。当前正式版本为 **2.1.70 / 插件 1.8.13**（本地 9000），保留跨账号未读提醒、IME 选词保护、复制粘贴、滚动和翻译修复。

项目目录：`/Users/macbock/Downloads/ShardBrowser-single-window`。

## 当前代码与安装包

- 桌面源码：`ShardBrowser/`，Windows / macOS 共用同一工作区与页面逻辑。
- 插件源码：`shardx-web-assistant-local/`；桌面内置运行时位于 `ShardBrowser/src-tauri/browser-extension/shardx-web-assistant/`。
- [Windows ZIP](artifacts/current/packages/windows/2.1.70/Niu-MouMou-2.1.70-windows-x64.zip) · [Windows EXE](artifacts/current/packages/windows/2.1.70/Niu-MouMou-2.1.70-windows-x64.exe)
- [macOS arm64 DMG](artifacts/current/packages/macos/2.1.70/Niu-MouMou_2.1.70_macOS-arm64.dmg)
- [插件 1.8.13](artifacts/current/packages/extension/1.8.13-local-9000/) · [服务端发布](artifacts/current/packages/services/ai-docker/README.md)
- [最新构建验证](artifacts/current/formal-plugin-1813-release-20261207/VERIFICATION.txt) · [正式目录说明](docs/artifacts-guide.md)

双端分发目录各只保留正式 `2.1.70`。此前 `2.1.69` 原包和五份版本配置已独立备份，账号及用户配置保留。
197 项回归通过，1 项 Windows 专用测试在 macOS 跳过；双端构建、嵌入文件、版本字段、哈希和独立副本回滚已验证。
本轮未向 Windows 虚拟机安装，未新增真实账号 GUI 或长期压力验收。详细结果以发布验证记录为准。

## 构建与开发

```sh
cd ShardBrowser
npm install
npm run check:i18n
npm run build
npm run test:viewport
npm run test:workspace
```

- [桌面打包](ShardBrowser/docs/PACKAGING.md)、[共享编译缓存](docs/shared-build-cache.md)、[分支说明](BRANCHES.md)。
- macOS 包保留 `artifacts/current/native-engine-input/ENGINE-LOCK.json` 锁定内核；Windows 包包含启动器与 WebView2 加载器，需已准备浏览器运行时及 WebView2 Runtime。
- Windows 使用原生 HWND 子窗口；macOS 使用原生图层桥接。系统加密的登录凭证不直接跨系统互换。

## 工作区

- `ShardBrowser/`：桌面程序、测试、内置插件及许可服务源码。
- `shardx-web-assistant-local/`：独立插件源码。
- `liaoyi-ai-assistant-docker/`、`local-deploy/`：业务服务与部署材料，保持原样。
- `docs/`、`reverse-worklog/`：架构、操作及历史研究文档；不是旧桌面源码副本。
- `artifacts/current/`：最新正式包、必要构建输入及验证记录。

源码及未提交修改保留；账号、Cookie、数据库、许可配置、Git 历史、共享编译缓存未清理。旧文件按你的选择留在废纸篓；清空会移除恢复材料。位置：`/Users/macbock/.Trash/ShardBrowser-archives/2026-12-03-dual-latest-only-132431`。

## 2026-12-04 正式包目录更新

最新滚动与地图修复包使用正式 `2.1.69` 目录及包名，EXE/DMG 字节与专项验证包一致。
目录与校验记录见 `artifacts/current/release-layout-20261204/VERIFICATION.txt`。
N95/N100 12/16GB 的15独立浏览器长期性能及客户原地图消息验收仍未完成；目录归档不改变上述验证边界。

旧分发目录清理记录：`artifacts/current/formal-only-cleanup-20261204/VERIFICATION.txt`。
