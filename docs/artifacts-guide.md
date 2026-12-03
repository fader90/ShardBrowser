# 当前安装包与产物目录

核对日期：2026-12-03。以下路径相对于本工作区；本次清理不改业务代码或安装包字节。

## 当前分发入口

| 平台 | 唯一当前版本目录 |
| --- | --- |
| Windows x64 | [2.1.68-plugin-1.8.11-white-screen-fix](../artifacts/current/packages/windows/2.1.68-plugin-1.8.11-white-screen-fix/) |
| macOS arm64 | [2.1.68-plugin-1.8.11-white-screen-fix](../artifacts/current/packages/macos/2.1.68-plugin-1.8.11-white-screen-fix/) |
| 独立插件 | [1.8.11](../artifacts/current/packages/extension/README.md) |
| 服务端 | [1.6.63 local-9000](../artifacts/current/packages/services/ai-docker/README.md) |

同版本号可能有不同构建，以 SHA256 和 `BUILD-PROVENANCE.json` 为准。插件原始输入与 desktop 集成版均是 1.8.11；旧 1.8.5 已移出。

## 保留内容

- `ShardBrowser/`：当前共享桌面代码、测试、内置插件。
- `shardx-web-assistant-local/`：当前独立插件代码。
- `artifacts/current/native-engine-input/`：锁定的 macOS 构建内核。
- Node 依赖和共享 Rust 编译缓存：继续用于构建，不作为旧版本源码清理。
- [release-validation/](../artifacts/current/release-validation/README.md)：最新双端发布的测试证据。
- 服务端、用户配置、账号登录数据、聊天备份和 Git 历史保持原样。

Windows 原生 HWND 回归在虚拟机内通过 24 项。现场 WhatsApp 白屏与 N100 多账号性能尚未复现验收。

## 已移出的旧内容

双端旧 1.8.5 / 1.8.11 发布目录、旧版独立插件、`artifacts/history/` 历史桌面副本、闲置 `artifacts/testing/` 和三个旧路径兼容链接已移出工作目录；按你的选择留在废纸篓：

`/Users/macbock/.Trash/ShardBrowser-archives/2026-12-03-dual-latest-only-132431`

[清理清单与完整验证](../artifacts/current/cleanup-20261203/VERIFICATION.txt) · [回滚脚本](../artifacts/current/cleanup-20261203/ROLLBACK.sh)。旧文档中的历史绝对路径仅表示当时状态；恢复时使用本次清单，不直接运行历史回滚脚本。
