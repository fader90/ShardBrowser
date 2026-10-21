# 分支与交付导航

核对日期：2026-10-22。远端共 11 个分支，无开放 PR。GitHub 的 Compare & pull request 横幅只是建议创建 PR，不表示已有 PR，也不表示分支可以删除。

## 当前入口

| 用途 | 分支 | 使用方式 |
| --- | --- | --- |
| 默认主线 | `main` | 当前仍是导入基线，不是最新产品版本；本轮未合并或修改默认分支 |
| 当前产品源码 | `codex/niuniu-2.1.12-contact-stability` | 桌面 2.1.12 / 插件 1.7.42；日常功能测试及双端产品源码来源 |
| 固定 Windows 打包和缓存 | `codex/package-niuniu-2.0.4-1724` | 名称中的 2.0.4 是历史名称，不是输出版本；运行该分支 workflow，checkout 指定产品分支并核对完整 SHA |

开发分支可以变化，Windows workflow 运行分支不要随版本变化。不要为了改名新建缓存分支，否则会再次丢失分支作用域内的 Cargo target 缓存。

## 打包流程

1. 在产品分支提交并推送本次要打包的代码；先确认版本与插件内容。
2. 在该源码目录执行 `cd ShardBrowser && npm run package:win`。
3. 脚本先复用相同 SHA 的已有构建；没有时在固定缓存分支运行 workflow，传入 `source_branch` 和 `source_sha`。
4. Runner checkout 产品分支后核对 SHA。分支在排队期间移动时会拒绝构建，不会静默打错版本。
5. EXE 运行库自检和哈希验证后提供便携 ZIP；授权服务和桌面完整回归继续执行。默认不等待后置检查，完整验收用 `SHARDX_WAIT_FOR_CHECKS=1 npm run package:win`。

macOS DMG 应与 Windows provenance 使用相同产品源码；不要以 workflow 所在分支的版本号判断 EXE 版本。详细命令见 [PACKAGING.md](ShardBrowser/docs/PACKAGING.md)。

## 历史分支

下表的“独有提交”是相对当前产品分支的 Git 可达关系，不等于缺少同样的功能，也不证明内容已合并。删除前需再比较文件差异及 cherry-pick 等价补丁。

| 分支 | 相对当前产品分支 | 本轮处理 |
| --- | --- | --- |
| `codex/desktop-2.1.1-flow-fixes` | 5 个独有提交 | 保留；旧授权、代理和 Windows 测试修复需核对 |
| `codex/niuniu-2.1.10-windows-build` | 3 个独有提交 | 保留；名称虽为 2.1.10，分支 tip 实际发布 2.1.11 |
| `codex/windows-2.1.0-sync` | 1 个独有提交 | 保留；旧 Windows 同步及来源记录 |
| `codex/windows-2.1.8-sync` | 4 个独有提交 | 保留；旧版本同步记录 |
| `codex/windows-2.1.9-sync` | 5 个独有提交 | 保留；旧版本同步记录 |
| `codex/windows-exe-test` | 已是产品分支祖先 | 历史入口，不再用于日常打包；本轮未删除 |
| `codex/niuniu-branding` | 与 `main` 无共同祖先 | 独立旧历史，保留，不直接合并 |
| `codex/windows-release-2.0.4-no-star-20261019` | 与 `main` 无共同祖先 | 独立旧历史，保留，不直接合并 |

本轮没有删除或重命名任何远端分支、切换默认分支或覆盖用户未提交修改。历史 worktree、账号数据、密钥、数据库及唯一备份不在本轮整理范围。

## 耗时与验证口径

- 原 2.1.12 冷缓存 run `39609590870`：Rust release 42 分 39 秒，完整 CI 约 53 分 42 秒；0 个 sccache hit、666 个 Rust cache miss。
- 固定缓存分支验证 run `39623116239` / `39625632713`：EXE 构建步骤分别 6 分 48 秒 / 8 分 01 秒，Rust release 分别 5 分 15 秒 / 5 分 45 秒；两次完整回归均为 104 通过、0 失败、2 忽略。
- 自动下载、哈希验证和便携 ZIP 生成已端到端通过；正式交付目录原包未被临时验证包覆盖。ZIP 本身不是数十分钟的瓶颈。
- v3 快照调整为 EXE 构建后、测试前保存，避免测试专用 `NIUNIU_TEST_MANIFEST=1` 改变 build-script fingerprint。该调整的额外收益仍需两次连续构建验证，不能承诺秒级编译。
- run `39628799034` 失败原因是手工传入了错误的完整 SHA。真实 SHA 为 `578f3f1e663cb61eaf2c8a83efcaf6c357371573`；不是 GitHub 禁止跨分支 checkout SHA。当前改用分支 checkout 后核验 SHA，并已在 run `39630469350` 通过该步骤。
