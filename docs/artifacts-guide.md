# 当前交付与目录约定

项目目录：`/Users/macbock/Downloads/ShardBrowser-single-window`。

## 当前版本与分发包

- 桌面 **2.1.68**，名称 **Niu-MōuMōu**，ASCII 包名前缀 `Niu-MouMou`。
- `artifacts/current/packages/windows/2.1.68-plugin-1.8.5/`：Windows x64 ZIP、EXE、WebView2 加载器、SHA256 与构建来源。
- `artifacts/current/packages/macos/2.1.68-plugin-1.8.5/`：macOS arm64 DMG、SHA256 与构建来源。
- `artifacts/current/packages/extension/`：原始插件 1.8.5 ZIP、校验值与同版本可加载目录。
- `artifacts/current/native-engine-input/`：指向本次已校验的完整内核；避免保留重复实体副本。

## 保留的最新材料

- `artifacts/current/rebuild-2.1.68-plugin-1.8.5-20261202/`：最新同源双端交付、源码快照、原始插件输入、完整内核和必要回滚材料。
- `artifacts/current/performance-2.1.68/`：最新性能验收、仍在运行的验证桥接服务与构建使用的代理引擎缓存。
- `artifacts/current/whatsapp-startup-parity-20261202/`：最新启动验证工具。
- `artifacts/current/windows-2.1.60/vm/noVNC-1.6.0/`：活动 websockify 服务的静态文件依赖，不是旧版分发包。
- `artifacts/current/cleanup-latest-20261202/`：本次清理映射、原始文件校验、前后布局、验证与可执行回滚工具。

## 历史与恢复

旧安装包、旧验证材料、重复代理备份及过期插件已移入系统废纸篓中的独立目录。完整原路径、目标路径与校验值见清理目录 `PLAN.json`。恢复工具会检查冲突，不覆盖后续修改。历史文档内的旧验证路径属于当时记录，不代表当前分发版本。

开发源码、未提交更改、Git 历史、Cargo 共享缓存、依赖目录、本地服务配置及账号数据保持原状。本次移动不会立即释放磁盘空间，废纸篓内容保留恢复能力。

## Windows 修复版归入正式目录（2026-12-02）

`2.1.68-plugin-1.8.5-whatsapp-restore-fix/` 的 ZIP、EXE、加载器、构建来源和校验文件已统一归入 `artifacts/current/packages/windows/2.1.68-plugin-1.8.5/`。分发区不再保留修复版临时目录；旧正式包与原始修复包已备份到独立废纸篓目录。本次校验及恢复工具见 `artifacts/current/promote-windows-restore-fix-20261202/`，历史验收记录不作改写。macOS 与插件包未变。
