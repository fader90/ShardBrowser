# Niu-MōuMōu

Niu-MōuMōu 单窗口多档案浏览器工作区。Windows 与 macOS 当前版本均为 **2.1.68**，内置本地 9000 插件 **1.8.5**。

固定项目目录：`/Users/macbock/Downloads/ShardBrowser-single-window`。源码、安装包和迁移恢复材料统一保存在本目录内：

- Windows 2.1.68：[ZIP](artifacts/current/packages/windows/2.1.68-plugin-1.8.5/Niu-MouMou-2.1.68-windows-x64.zip)、[EXE](artifacts/current/packages/windows/2.1.68-plugin-1.8.5/Niu-MouMou-2.1.68-windows-x64.exe)。
- macOS 2.1.68：[DMG](artifacts/current/packages/macos/2.1.68-plugin-1.8.5/Niu-MouMou_2.1.68_macOS-arm64.dmg)。
- 目录整理与恢复：[最新清理记录](artifacts/history/2026-12-02/cleanup-latest-20261202/VERIFICATION.txt)。旧包与历史副本已移入可恢复的系统废纸篓，原路径和恢复映射见同目录 `PLAN.json`。

`artifacts/current/` 仅保存当前安装包和实体构建内核，另留三个测试服务兼容链接；测试工具位于 `artifacts/testing/`，交付与回滚记录位于 `artifacts/history/2026-12-02/`。详见 [产物目录导航](artifacts/README.md) 与 [本次分层记录](docs/artifacts-layout-2026-12-02.md)。下文旧版验证路径为历史记录，恢复位置以清理映射为准。

## Branch And Packaging Guide

- [Branch roles and retained history](BRANCHES.md): `main` contains the product source; the Windows cache branch is retained for packaging infrastructure.
- [Packaging instructions](ShardBrowser/docs/PACKAGING.md): use `npm run package:win` from pushed `main`; do not build each feature branch with a separate Windows cache.
- [Local artifacts guide](docs/artifacts-guide.md): explains the files present in this checkout and the output directories used by packaging scripts. `artifacts/` is ignored by Git; release packages are generated separately.

## Workspace layout

- `ShardBrowser/` - Tauri desktop application and bundled browser assistant.
- `liaoyi-ai-assistant-docker/` - Docker service for the AI assistant.
- `local-deploy/` - Local license server deployment files.
- `shardx-web-assistant-local/` - Standalone browser assistant source.
- `reverse-worklog/` - Analysis notes and supporting documentation.
- `docs/` - [Design, implementation, demo, and validation documentation](docs/README.md).
- `artifacts/` - Local source snapshots, verification logs, test dependencies, and generated delivery packages; [directory guide](docs/artifacts-guide.md).

The license service packaging script reads source from `ShardBrowser/services/license-server/`. The separate `local-deploy/niuniu-license-server/` directory contains deployment material with its own version; changes there do not automatically update the packaged service.

## Development

The desktop application is in `ShardBrowser/`:

```sh
cd ShardBrowser
npm install
npm run check:i18n
npm run build
```

Rust desktop builds require a current Rust toolchain and the platform dependencies described in `ShardBrowser/README.md`.

## Repository hygiene

Dependencies, build output, release archives, local credentials, cookies, and runtime databases are ignored by the root `.gitignore`. Use the example environment files when configuring local services.

## 当前 macOS 交付

- 应用名称与图标：Niu-MōuMōu，统一牛标识；数据目录和应用 identifier 保持兼容。
- 安装包与构建内核：`artifacts/current/`；验证工具与历史材料分别在 `artifacts/testing/`、`artifacts/history/`。
- 插件输入：`shardx-web-assistant-local/`，用户指定 ZIP 的原始本地 9000 v1.8.5 运行文件（逐文件 SHA-256 一致）。
- 打包：`cd ShardBrowser && node scripts/package-single-window-preview.mjs --variant local-9000 --platform macos --extension-source ../shardx-web-assistant-local --build`。默认校验并捆绑 `artifacts/current/native-engine-input/ENGINE-LOCK.json` 对应的内核；实际锁和源文件散列记录在 `PREVIEW-INPUTS.json`。

## Windows 单窗口工作台

Windows 原生子窗口承载、构建入口和验收方法见 [Windows 交付说明](docs/windows-native-workspace.md)。

2.1.65 的 Windows ZIP 与 macOS DMG 使用相同版本的共享工作区和页面控制代码。Windows 通过 HWND 子窗口承载浏览器，启动器界面使用 WebView2；macOS 通过原生图层桥接浏览器，启动器界面使用系统 WKWebView。

当前 Windows ZIP 携带启动器和 WebView2 加载器，使用已安装的 Chromium 158.0.8127.36 / build 4 内核；DMG 自带固定内核。Windows 需要单独准备浏览器运行时和 WebView2 Runtime。Windows 打包如显式提供 `--native-engine-lock` 或 `SHARDX_NATIVE_ENGINE_LOCK`，会先验证 Windows x64 内核再捆绑。不同系统的用户数据和系统加密凭证不应直接互换。

本轮源码快照、差异、验证日志、平台差异和可执行回滚脚本位于 `artifacts/current/parity-2.1.65/`。`npm run test:packaging` 覆盖默认内核、环境变量内核、平台与架构、资源完整性及发布版本一致性。

2.1.66 修复跨平台 ZIP 迁移被过期 Cookie 中止的问题：导出过滤已过期项，导入跳过在传输或保存期间过期的项，保留有效与会话 Cookie，非法数据仍整批拒绝。兼容性与回归材料位于 `artifacts/current/cookie-transfer-2.1.66/`。

2.1.67 修复旧格式档案的空字符串依赖 ID 导致 ZIP 导出失败的问题。当前源码版本与 Windows 安装包的构建来源校验一致，安装包文件名沿用构建时名称，校验值及包内文件保持不变。

Windows 正式目录现为 WhatsApp 启动恢复修复版；[归档及校验记录](artifacts/history/2026-12-02/promote-windows-restore-fix-20261202/VERIFICATION.txt)。版本号与正式下载路径保持不变；macOS 包未替换。

Windows 正式目录已更新为 N100 多开、账号切换与指纹分辨率修复版（保留 WhatsApp 登录恢复修复）；[本次归档校验](artifacts/history/2026-12-02/promote-windows-n100-fix-20261202/VERIFICATION.txt)。下载路径和版本号保持不变，macOS 与插件包未替换。
