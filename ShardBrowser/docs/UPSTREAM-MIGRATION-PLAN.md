# 上游功能渐进移植计划

日期：2026-11-26

## 基线与原则

- 定制基线：`7102b893954af3f92e4727bd1baec27a7db85096`。
- 第一批兼容提交：`8f9fef56839d242a53be89afde6dfc93e51cc54d`。
- 上游锁定：`254896c2ff769e5c9be20201dca74152d84fd80b`。
- 只按功能和数据/API 契约移植；不做根目录或整仓覆盖。
- 不修改原工作区、已安装程序、真实用户配置或在线 LAN 服务。
- 每阶段单独测试并记录；涉及配置格式的变更必须可重复迁移、保留未知字段并能回退。
- 不采用上游官方更新源、签名密钥、产品标识或扩展归档覆盖 niuniu 定制值。

## 阶段

| 阶段 | 内容 | 状态 / 验收 |
|---|---|---|
| 0. 基线和差异清单 | 固定上游 HEAD；保留原始提交、哈希与第一批隔离分支；区分文件重组和真实功能差异。 | 已完成；上游 HEAD 已复核；已有 2026-11-25 文件级清单。 |
| 1. 内核与配置兼容 | Chromium 158 分平台描述、macOS Cookie v11 只读读取、SDK 2.1.7、系统平台版本字段校正、旧配置幂等迁移。 | 已接入并通过 6 项平台版本、4 项模板迁移及完整桌面 Rust 回归中的 168 项；迁移签名已升到 `niuniu-m2`。 |
| 2. 原生权限与生命周期 | macOS 相机/麦克风用途说明与 entitlement；Dock Reopen 窗口恢复。不得导入上游签名/更新配置。 | 已实现，plist 和桌面 Rust 回归通过；macOS 真机授权/恢复仍待验收。 |
| 3. 内核周边能力 | Widevine 首次启动/版本检测、Linux CDM hint、代理链路与扩展更新能力。先梳理既有实现，再只补实缺。 | Linux Widevine CDM hint 已覆盖已有及新复制版本，幂等测试通过；尚未增加上游的首次启动联网下载，需评估代理、授权和启动时延后再决定。 |
| 4. 高价值桌面功能 | 配置噪声提示；书签目录导入/批量操作；标签 API/MCP；模板和配置保护；Web Store 代理、Change IP 与检测服务设置。 | ClientRects 噪声风险提示已加入中英文 UI；其余功能待逐项移植，每项先核对前后端/API/存储影响与定制产品契合度。 |
| 5. 团队/同步服务 | 对照上游 space/team-server 与现有授权、AI/插件服务、LAN 部署的边界，评估数据模型、认证、API、备份、端口和运维。 | 先做兼容设计和隔离验证；不直接接入或替换生产服务。 |
| 6. 正式构建和发布验收 | 保持桌面版本/标识策略明确；按现行 `SHARDX_EXTENSION_SOURCE` 打包；重建 EXE、ZIP、DMG，核对 provenance、插件版本、签名和升级路径。 | 待前序阶段验收后执行；本计划不自动覆盖现有归档。 |

## 每阶段通用门槛

1. 变更前确认本地调用链、上游实现、相关测试和定制保护清单。
2. 新增/更新针对性测试；运行该模块测试及完整桌面 Rust、前端和相关 SDK 回归。
3. 对旧配置、缺字段配置、未知字段和迁移重复执行做断言。
4. 用隔离副本演练回退；更新分支保持可构建状态。
5. 任何 Windows/macOS 实机验证未实际执行时均标为待验收，不用跨平台编译替代。

## 定制保护边界

- 授权、niuniu 产品身份、数据目录、代理链、通知和关闭生命周期保持既有行为。
- 内置开发扩展与正式 LAN 扩展版本不同是有意的；正式归档扩展仍由既有打包覆盖点提供。
- 桌面 runtime manifest 与 SDK manifest 共用字段时保持协议兼容；桌面客户端不因 SDK 升级而改变发布身份。
- 官方 updater、team-server 或官方密钥/端点不直接并入定制版。

## 本轮验证记录

- Rust 定向：`cargo test --manifest-path src-tauri/Cargo.toml platform_version --lib`，7 passed（含 5 项平台版本和 2 项 Android 模板迁移）。
- Rust 定向：`cargo test --manifest-path src-tauri/Cargo.toml adopt_tests --lib`，4 passed。
- Rust 定向：`cargo test --manifest-path src-tauri/Cargo.toml widevine_tests --lib`，1 passed。
- Rust 全量：168 passed，3 ignored；1 个既有授权集成测试因本机 Node 24 缺少 `libsimdjson.26.dylib` 启动 fixture 失败，未涉及本轮代码。
- 前端：TypeScript 检查与 Vite production build 通过（使用工作区 bundled Node）。
- 配置：`tauri.conf.json`、`Info.plist`、`Entitlements.plist` 校验通过。
