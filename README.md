# Niu-MōuMōu

单窗口多档案浏览器工作区。Windows / macOS 当前交付版本 **2.1.68**，内置本地 9000 插件 **1.8.11**；当前包为白屏恢复修复版。

项目目录：`/Users/macbock/Downloads/ShardBrowser-single-window`。

## 当前代码与安装包

- 桌面源码：`ShardBrowser/`，Windows / macOS 共用同一工作区与页面逻辑。
- 插件源码：`shardx-web-assistant-local/`；桌面内置运行时位于 `ShardBrowser/src-tauri/browser-extension/shardx-web-assistant/`。
- [Windows ZIP](artifacts/current/packages/windows/2.1.68-plugin-1.8.11-white-screen-fix/Niu-MouMou-2.1.68-windows-x64.zip) · [Windows EXE](artifacts/current/packages/windows/2.1.68-plugin-1.8.11-white-screen-fix/Niu-MouMou-2.1.68-windows-x64.exe)
- [macOS arm64 DMG](artifacts/current/packages/macos/2.1.68-plugin-1.8.11-white-screen-fix/Niu-MouMou_2.1.68_macOS-arm64.dmg)
- [插件 1.8.11](artifacts/current/packages/extension/README.md) · [服务端发布](artifacts/current/packages/services/ai-docker/README.md)
- [最新构建验证](artifacts/current/release-validation/README.md) · [目录清理与恢复](artifacts/current/cleanup-20261203/VERIFICATION.txt)

双端正式目录各保留一个最新版本；旧包、旧测试副本已移出工作目录至独立备份。版本号相同的历史构建不代表字节相同，请以 SHA256 和 `BUILD-PROVENANCE.json` 为准。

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
