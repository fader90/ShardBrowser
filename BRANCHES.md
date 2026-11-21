# 分支与交付导航

核对日期：2026-10-22。整理前远端有 11 个分支和 2 个开放 PR。本次将最新桌面 2.1.12 / 插件 1.7.42 产品代码归并到 `main`，保留唯一具有运行职责的 Windows 打包缓存分支；其他旧分支以归档 tag 和仓库外 bundle 保留历史后删除。

## 当前入口

| 用途 | 分支 | 使用方式 |
| --- | --- | --- |
| 默认主线与产品源码 | `main` | 完整产品仓库；桌面源码 2.1.15 / 插件 1.7.54；当前各平台交付以 provenance 为准 |
| 192.168.9.22 独立交付 | `codex/server-192-168-9-22` | 正式桌面 2.1.40 / 插件 1.7.93.3 / 完整服务端 1.6.50（模式B，独立18999端口，含npm下载修复）；独立归档 `artifacts/branches/192.168.9.22/archive/`，配方见 `deployments/lan-192-168-9-22/`；不覆盖 main 正式归档 |
| 固定 Windows 打包和缓存 | `codex/package-niuniu-2.0.4-1724` | 名称中的 2.0.4 是历史名称，不是输出版本；承载稳定 workflow 与 Cargo 缓存，不作为产品源码主线 |

开发分支可以变化，Windows workflow 运行分支不要随版本变化。不要为了改名新建缓存分支，否则会再次丢失分支作用域内的 Cargo target 缓存。

## 打包流程

1. 在 `main` 提交并推送本次要打包的代码；先确认版本与插件内容。
2. 在该源码目录执行 `cd ShardBrowser && npm run package:win`。
3. 脚本先复用相同 SHA 的已有构建；没有时在固定缓存分支运行 workflow，传入 `source_branch=main` 和 `source_sha`。
4. Runner checkout `main` 后核对 SHA。分支在排队期间移动时会拒绝构建，不会静默打错版本。
5. EXE 运行库自检和哈希验证后提供便携 ZIP；授权服务和桌面完整回归继续执行。默认不等待后置检查，完整验收用 `SHARDX_WAIT_FOR_CHECKS=1 npm run package:win`。

macOS DMG 应与 Windows provenance 使用相同产品源码；不要以 workflow 所在分支的版本号判断 EXE 版本。详细命令见 [PACKAGING.md](ShardBrowser/docs/PACKAGING.md)。

## 历史分支

归档标签格式为 `archive/2026-10-22/<原分支名>`，标签指向清理前的原始 tip；所有引用另保存在仓库外的完整 Git bundle。

| 原分支 | 原始 tip | 处理 |
| --- | --- | --- |
| `codex/desktop-2.1.1-flow-fixes` | `2f7be3cb31646a660d8261549d9dd5573633b9a6` | 历史保留；已审计桌面修复来源 |
| `codex/niuniu-2.1.10-windows-build` | `4f12dd094a23e19a9bc79a151840ad26730c8e7d` | 历史保留；较旧 2.1.11 发布快照 |
| `codex/niuniu-2.1.12-contact-stability` | `218ff1da048cb4761c5dcef4a6a22a5d90282da0` | 最新产品源码已合入 `main` |
| `codex/windows-2.1.0-sync` | `11c504d075ab265b4fcc9d48d558681c668c264d` | 历史保留；来源记录已归档 |
| `codex/windows-2.1.8-sync` | `a6eb566d43f9cf4020afcf14fa613772a112be4b` | 历史保留；旧版本同步记录 |
| `codex/windows-2.1.9-sync` | `0c32699a8a02c6d37949180f029a8ece046165a9` | 历史保留；旧版本同步记录 |
| `codex/windows-exe-test` | `ef6840d7996f766aa7cab59247d5f5dc7bfd0a6b` | 历史保留；旧测试构建线 |
| `codex/niuniu-branding` | `28318d1c4540fc5dee69c8b4ef12b6ed79c17b4c` | 独立历史快照，不与当前产品线合并 |
| `codex/windows-release-2.0.4-no-star-20261019` | `4ae8c3da6105cb721a1d952bb376dab234fbac8f` | 独立历史快照，不与当前产品线合并 |

`密钥.txt` 等本地密钥未被读取或提交。清理分支不会清除仍在本机的 worktree 或修改。

## 耗时与验证口径

- 原 2.1.12 冷缓存 run `39609590870`：Rust release 42 分 39 秒，完整 CI 约 53 分 42 秒；0 个 sccache hit、666 个 Rust cache miss。
- 固定缓存分支验证 run `39623116239` / `39625632713`：EXE 构建步骤分别 6 分 48 秒 / 8 分 01 秒，Rust release 分别 5 分 15 秒 / 5 分 45 秒；两次完整回归均为 104 通过、0 失败、2 忽略。
- 自动下载、哈希验证和便携 ZIP 生成已端到端通过；正式交付目录原包未被临时验证包覆盖。ZIP 本身不是数十分钟的瓶颈。
- v3 快照调整为 EXE 构建后、测试前保存，避免测试专用 `NIUNIU_TEST_MANIFEST=1` 改变 build-script fingerprint。该调整的额外收益仍需两次连续构建验证，不能承诺秒级编译。
- run `39628799034` 失败原因是手工传入了错误的完整 SHA。真实 SHA 为 `578f3f1e663cb61eaf2c8a83efcaf6c357371573`；不是 GitHub 禁止跨分支 checkout SHA。当前改用分支 checkout 后核验 SHA，并已在 run `39630469350` 通过该步骤。
