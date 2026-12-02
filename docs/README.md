# 文档导航

整理日期：2026-12-02。当前使用说明与历史调查记录分开；旧报告不代表当前发布状态。

## 当前使用

| 入口 | 内容 |
| --- | --- |
| [运行与迁移](native-windowless-preview.md) | 单窗口架构、配置迁移、插件与数据兼容 |
| [Windows 工作台](windows-native-workspace.md) | 原生窗口承载、构建入口及验收边界 |
| [当前安装包与产物](artifacts-guide.md) | 当前包、构建内核、验证工具和保留规则 |
| [共享编译缓存](shared-build-cache.md) | Rust 缓存复用与隔离要求 |
| [旧聊天合并与恢复](local-9000-旧聊天备份合并与恢复记录-2026-12-02.md) | local-9000 数据恢复过程与证据时效；保留原文 |
| [产物目录分层](artifacts-layout-2026-12-02.md) | current/testing/history 分工、兼容链接与回滚 |
| [本次目录清理](cleanup-2026-12-02.md) | 清理范围、备份位置、校验与恢复方式 |

## 演示与测试

- [静态工作台演示](single-window-demo.html)：仅演示交互，不连接真实账号。
- 模板、样式、脚本：`single-window-demo.template.html`、`single-window-demo.css`、`single-window-demo.mjs`；状态模型：`single-window-model.mjs`。
- 构建入口：[build-single-window-demo.mjs](build-single-window-demo.mjs)。
- 模型测试：[tests/single-window-model.test.mjs](tests/single-window-model.test.mjs)。

这些文件保留原路径，现有构建及测试命令继续有效：

```sh
node docs/build-single-window-demo.mjs
node --test docs/tests/single-window-model.test.mjs
```

## 历史与其他入口

- [历史文档索引](history/README.md)：2026 年 11 月的方案、调查与阶段验收记录；原文保留。
- [工作区说明](../README.md)、[分支历史](../BRANCHES.md)、[桌面打包说明](../ShardBrowser/docs/PACKAGING.md)。
