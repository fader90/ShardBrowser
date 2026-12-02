# 产物目录分层记录（2026-12-02）

## 目标与结果布局

`artifacts/current/` 原先混放安装包、内核、活跃验证工具和七个历史任务。本次将数据分开，保留服务旧路径兼容，不删除安装包、账号数据或活跃测试材料。

```text
artifacts/
  current/
    packages/                 正式分发
    native-engine-input/      实体构建内核
    n100-chat-scroll-vm-20261202 -> ../testing/同名目录
    performance-2.1.68          -> ../testing/同名目录
    windows-2.1.60              -> ../testing/同名目录
  testing/                    活跃工具与依赖（三个实体目录）
  history/2026-12-02/          七个已结束任务
```

## 路径映射

- `artifacts/current/cleanup-latest-20261202/` → `artifacts/history/2026-12-02/cleanup-latest-20261202/`。
- `artifacts/current/n100-chat-scroll-15-20261202/` → `artifacts/history/2026-12-02/n100-chat-scroll-15-20261202/`。
- `artifacts/current/n100-startup-screen-20261202/` → `artifacts/history/2026-12-02/n100-startup-screen-20261202/`。
- `artifacts/current/promote-windows-n100-fix-20261202/` → `artifacts/history/2026-12-02/promote-windows-n100-fix-20261202/`。
- `artifacts/current/promote-windows-restore-fix-20261202/` → `artifacts/history/2026-12-02/promote-windows-restore-fix-20261202/`。
- `artifacts/current/rebuild-2.1.68-plugin-1.8.5-20261202/` → `artifacts/history/2026-12-02/rebuild-2.1.68-plugin-1.8.5-20261202/`。
- `artifacts/current/whatsapp-startup-parity-20261202/` → `artifacts/history/2026-12-02/whatsapp-startup-parity-20261202/`。
- `artifacts/current/n100-chat-scroll-vm-20261202/` → `artifacts/testing/n100-chat-scroll-vm-20261202/`。
- `artifacts/current/performance-2.1.68/` → `artifacts/testing/performance-2.1.68/`。
- `artifacts/current/windows-2.1.60/` → `artifacts/testing/windows-2.1.60/`。

- `artifacts/current/rebuild-2.1.68-plugin-1.8.5-20261202/recovered-native-engine/` → `artifacts/current/native-engine-input/`；历史位置改为相对链接。
- 移动后的 `performance-2.1.68/vm/` 安装包链接改为相对于新位置引用 `current/packages/`。

## 验证与恢复

事务备份：`/Users/macbock/Downloads/ShardBrowser-artifacts-layout-backup-20261202-220730`。本次前后散列、服务状态、测试输出、目录映射和回滚副本验证结果集中保存在该目录，不再往 `current/` 堆证据文件。

- [验证日志](/Users/macbock/Downloads/ShardBrowser-artifacts-layout-backup-20261202-220730/VERIFICATION.txt)
- [完整备份](/Users/macbock/Downloads/ShardBrowser-artifacts-layout-backup-20261202-220730/BACKUP.tar.gz)
- [回滚脚本](/Users/macbock/Downloads/ShardBrowser-artifacts-layout-backup-20261202-220730/ROLLBACK.sh)

从任意目录执行 `bash "/Users/macbock/Downloads/ShardBrowser-artifacts-layout-backup-20261202-220730/ROLLBACK.sh"` 可恢复整理前布局与导航文档。脚本先检查被改动文件是否仍匹配，冲突时退出以保留后续编辑；活动测试新增日志随目录移回，不用旧备份覆盖。

本次不重启三个测试服务。后续统一更新启动参数和脚本引用并验证后，才移除 `current/` 的三个兼容链接。安装包与内核内容不因目录分层改变，其他任务的源码改动保持原状。旧报告内的命令保留历史语境，不承诺直接从新目录重跑。
