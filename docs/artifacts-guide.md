# 当前安装包与产物目录

核对日期：2026-12-02。以下路径相对于本工作区；目录整理不等于重新执行产品功能验收。

## 1. 安装包：只从这里取

| 平台 | 当前路径 | 状态依据 |
| --- | --- | --- |
| Windows x64 | [2.1.68-plugin-1.8.5](../artifacts/current/packages/windows/2.1.68-plugin-1.8.5/) | 含后续 N100 聊天滚动优化；[交付记录](../artifacts/history/2026-12-02/n100-chat-scroll-15-20261202/VERIFICATION.txt) |
| macOS arm64 | [2.1.68-plugin-1.8.5](../artifacts/current/packages/macos/2.1.68-plugin-1.8.5/) | 双端打包阶段生成；未因后续 Windows 修复重建 |
| 服务端 | [1.6.63 local-9000 修复版](../artifacts/current/packages/services/ai-docker/README.md) | 2026-12-03 同步线上源码；完整 ZIP、SHA256、源码及构建来源；不含真实配置和数据库 |
| 独立浏览器插件 | [extension](../artifacts/current/packages/extension/) | 原始 local-9000 1.8.5 ZIP、SHA256 和可加载目录 |

相同版本号不代表相同构建。以实际 SHA256 和 `BUILD-PROVENANCE.json` 为准。Windows 包内插件有后续性能修复，独立插件 ZIP 仍保留原始输入。

## 2. 三层目录分工

- [current/](../artifacts/current/README.md)：仅放正式包和实体 `native-engine-input/`。后者用于 macOS 构建，不是可随意清理的缓存。
- [testing/](../artifacts/testing/README.md)：三个活跃验证目录，含 VM、VNC、noVNC、基线与运行日志。
- [history/](../artifacts/history/README.md)：七个已结束任务按日期归档，含报告、源码快照与回滚材料。

`current/` 还留有三个同名测试兼容链接，供正在运行的服务继续使用旧路径；链接不复制文件。VM 的安装包相对链接已修复。历史构建目录通过链接引用独立后的当前内核。

## 3. 保存与清理约定

- 正式包保留 SHA256、加载器与构建来源；本次不改包内容。
- 活跃依赖在测试服务及其引用退出使用前保留；不得仅凭目录名旧就删除。
- 已结束任务归档到 `history/<日期>/`，不要继续堆入 `current/`。
- 历史报告保留原文，旧路径和命令需先核对 [分层映射](artifacts-layout-2026-12-02.md)；前次移出的副本见 [清理记录](cleanup-2026-12-02.md)。
- `artifacts/` 由 Git 忽略；代码提交不能代替本地产物备份。
