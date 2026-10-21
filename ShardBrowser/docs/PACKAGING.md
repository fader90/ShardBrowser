# niuniu 打包文档

本文档说明 niuniu 的 macOS DMG、Windows EXE 和正式 Release 打包流程。

当前交付基线：程序 **2.1.12**、内置插件 **1.7.42**。每次构建仍以目标提交中的版本和 provenance 为准；分支用途及历史保留依据见 [分支导航](../../BRANCHES.md)。授权服务快速网络配置同步需要 **1.3.5 或更新版本**；较旧服务仍可通过标准启动续验更新授权，但不会热同步路由。macOS 包使用 ad-hoc 签名，未进行 Apple 公证；Windows EXE 未进行 Authenticode 签名。

## 2.1.1 授权与桌面流程修复

2.1.1 修复启动授权同步顺序、同一配置并发启动、失效绑定代理静默直连、运行中数据删除、IPv6 代理检测、HTTPS 代理探测及大签名授权响应被 32 KiB 限额误拒等问题。两平台共用提交 `2f7be3cb31646a660d8261549d9dd5573633b9a6`，内置插件均为 1.7.26。Windows 原生 CI 运行完整 Rust 回归后才发布 EXE；修复验证记录见 `artifacts/archive/current/docs/DESKTOP-FLOW-AUDIT-2.1.1.md`。

客户端更新保留现有浏览器数据。已运行浏览器需退出并重新启动，才能应用新版启动和代理逻辑。macOS DMG 为 ad-hoc 签名，未进行 Apple 公证。Windows EXE 未进行 Authenticode 签名。

## 分支用途

| 分支 | 用途 | 状态 |
| --- | --- | --- |
| `main` | GitHub 默认主线 | 当前基线；不是 Windows 缓存分支 |
| `codex/niuniu-2.1.12-contact-stability` | niuniu 2.1.12 产品源码与当前功能测试 | 当前产品分支；提交后用 `npm run package:win` 打包 |
| `codex/package-niuniu-2.0.4-1724` | Windows workflow 与长期 Cargo 缓存 | 固定打包基础设施分支；手动触发时传入产品分支和 SHA |
| `codex/desktop-2.1.1-flow-fixes`、`codex/niuniu-2.1.10-windows-build` | 旧桌面修复与 2.1.10 构建 | 历史分支 |
| `codex/windows-2.1.0-sync`、`codex/windows-2.1.8-sync`、`codex/windows-2.1.9-sync` | 旧 Windows 版本同步 | 历史分支 |
| `codex/windows-exe-test` | 2.0.5 时代旧测试构建线 | 旧 workflow 分支，不作为当前打包入口 |
| `codex/niuniu-branding`、`codex/windows-release-2.0.4-no-star-20261019` | 旧品牌/授权版快照 | 独立历史线；不与 `main` 直接比较，不要合并到当前产品线 |

截至 2026-10-21，仓库没有打开中的 PR。历史分支仍可能包含未合并改动，所以此整理只标注用途，不自动删除远端引用。

## 2.1.2 桌面流程与品牌修复

Windows 浏览器运行时同时清除任务栏窗口菜单中的裸 `ShardX` 名称和带配置名称的标题；品牌标记升级后，旧运行时会重新提取再打标。工作区导入/导出和数据目录迁移会阻止并发启动及另一轮工作区操作。网络路由后台检查改为每 5 秒一次；旧授权服务缺少快速检查接口时，启动时回退到标准续验，后台探测降为每分钟一次。

本版完整审计与校验结果见 `artifacts/archive/current/docs/DESKTOP-FLOW-AUDIT-2.1.2.md`。Windows EXE 使用原生 Windows Actions 构建；本机 macOS 只能验证其 PE 格式、校验值和来源清单，不能替代 Windows 实机验收。

## 2.0.5 授权版

所有 DMG / EXE 共用 `src-tauri/license-config.json` 中的 Ed25519 公钥，不包含私钥。
默认授权地址为 `https://dmg.88honpay.com`，设置页隐藏服务地址，状态灯旁仅显示 `dmg` 作为服务标识。激活和续验使用构建时配置及已保存的授权地址。旧安装保存的 `http://127.0.0.1:8790` 会迁移到新默认地址，其他自定义授权地址保留。
配套 Docker 服务、密钥部署及授权规则见 [`services/license-server/README.md`](../services/license-server/README.md)。
构建和授权测试需 Node.js 24。运行 `node --test services/license-server/tests/*.test.mjs`、
`cargo test --manifest-path src-tauri/Cargo.toml --lib licensing::tests`、`npm run check:i18n`、`npm run build`。
授权规则不得用构建参数关闭；调试版也执行同一启动检查。
部署 ZIP 通过 `python3 scripts/package-license.py` 生成到正式归档 `artifacts/archive/current/packages/services/license-server/`，不包含 `.env`、数据库或签名私钥。插件和 AI Docker 包也写入同一正式归档，ZIP 文件名使用各自的最新版本号。桌面 DMG/EXE 也使用 current 下的固定分类目录，产品版本仅写入文件名。
需要指定交付位置时，可传入 `--output-dir /绝对路径/已有归档/packages/services/license-server`。默认使用固定正式归档 `artifacts/archive/current/`，不因桌面版本号变化额外创建服务归档目录。

## 1. 打包前检查

所有命令默认在仓库目录执行：

```bash
cd /Users/macbock/Downloads/ShardX/ShardBrowser
```

确认当前代码已经提交，并确认插件源码存在：

```bash
git status --short
git log -1 --oneline
test -f ../shardx-web-assistant-local/manifest.json
```

浏览器插件会在前端构建的 `prebuild` 阶段同步到
`src-tauri/browser-extension/shardx-web-assistant`。同步时会读取插件
`manifest.json` 的版本号，并复制运行时文件。

如果使用 Windows 打包脚本，当前分支必须已经推送到 `origin`，且远程分支
必须包含本地 `HEAD`：

```bash
git branch --show-current
git push origin "$(git branch --show-current)"
```

## 2. Windows x64 便携 EXE

这是最快的重复打包方式。它使用 GitHub Actions 的
`../.github/workflows/windows-test-build.yml`，在 Windows x64 runner 上编译
便携式 EXE，然后自动下载到本机。

Windows Actions 编译缓存按 workflow 运行分支隔离，而不是按检出的产品分支隔离。
固定缓存分支为 `codex/package-niuniu-2.0.4-1724`；`package:win` 会在该分支运行
workflow，并让 runner checkout 当前已推送的源码 commit SHA。这样功能分支变化不会冷启动
1.2 GB Cargo target 缓存。`Cargo.lock` 哈希变化时会从固定分支的最近缓存做 restore-key
回退，并在构建后保存新键；不变时复用精确键。EXE 上传后、完整回归开始前保存普通构建态
target，避免测试专用 `NIUNIU_TEST_MANIFEST=1` 污染下一轮缓存 fingerprint。缓存格式升级到
v3 后首轮会从 v2 快照迁移；是否能进一步减少相同源码的主 crate 重编，仍需连续构建实测。

分支职责固定为：`codex/package-niuniu-2.0.4-1724` 只承载稳定的 Windows workflow 和 Cargo
缓存；`codex/niuniu-2.1.12-contact-stability`（或后续功能分支）承载产品源码。不要在每个功能
分支复制或重建一套 Windows 缓存。脚本把功能分支名和完整 SHA 传入 workflow；runner 先 checkout
该已推送分支，再核对 checkout 的 HEAD 与 SHA 完全一致，避免输入错误 SHA 或分支移动时构建错版本。

### 环境要求

本机需要：

```text
git, gh, curl, unzip, zip, python3, shasum, tr
```

并且 `gh` 已登录有仓库访问权限：

```bash
gh auth status
```

### 执行打包

```bash
cd /Users/macbock/Downloads/ShardX/ShardBrowser
npm run package:win
```

脚本 `scripts/windows-test-exe.sh` 会：

1. 检查远程分支是否包含当前提交。
2. 查找当前提交已有的成功构建；没有时在固定缓存分支运行 Windows Actions，并传入当前完整 commit SHA。
3. 等待 `niuniu-<package.json版本>-windows-x64` artifact。
4. 下载 EXE、完整的 app-local Visual C++ 运行库、`SHA256SUMS.txt` 与 `BUILD-PROVENANCE.json`。
5. 强制检查 `msvcp140.dll` 和 `vcruntime140.dll`，校验所有文件的 SHA-256，再生成便携 ZIP。
6. 将 EXE、运行库 DLL、清单和 ZIP 发布到本机目录。

默认输出目录是分类归档中的 `artifacts/archive/current/packages/desktop/windows/`：

```text
/Users/macbock/Downloads/ShardX/artifacts/archive/current/packages/desktop/windows/niuniu-<版本>-windows-x64.exe
/Users/macbock/Downloads/ShardX/artifacts/archive/current/packages/desktop/windows/niuniu-<版本>-windows-x64.zip
/Users/macbock/Downloads/ShardX/artifacts/archive/current/packages/desktop/windows/SHA256SUMS.txt
```

Windows 请解压并在同一目录中运行 EXE；不要只复制单独的 EXE 文件。运行库 DLL 随 ZIP 一起提供，
其中 `msvcp140.dll` 用于解决全新 Windows 电脑缺少 Visual C++ 运行库时的启动错误。

可以临时指定其他输出目录：

```bash
SHARDX_WINDOWS_OUTPUT_DIR=/tmp/shardx-win npm run package:win
```

当前提交已经有成功构建、但需要重新编译时：

```bash
SHARDX_FORCE_BUILD=1 npm run package:win
```

默认在 SHA-256 校验通过后立即发布便携 ZIP 和完整运行目录，不等待 Actions 后置回归测试和缓存保存：

```bash
npm run package:win
```

CI 检查会继续在后台运行，可从命令输出的 Actions 地址查看结果。需要等全部检查通过后再发布文件时执行：

```bash
SHARDX_WAIT_FOR_CHECKS=1 npm run package:win
```

固定缓存分支的并发构建会排队，避免互相取消。默认缓存分支可用
`SHARDX_CACHE_BRANCH` 覆盖。

也可以直接手动触发同一流程：

```bash
gh workflow run windows-test-build.yml \
  --repo fader90/ShardX \
  --ref codex/package-niuniu-2.0.4-1724 \
  -f source_branch="$(git branch --show-current)" \
  -f source_sha="$(git rev-parse HEAD)"
```

`--ref` 决定 Cargo cache scope；`source_branch` 决定 runner 从哪里 checkout，`source_sha` 必须与
该分支当前 HEAD 完全相同。两者都必须已推送，否则打包会在 checkout/校验阶段失败。

### Windows EXE 本地验收

在 macOS 上只能检查 PE 格式和校验值，不能替代 Windows 实机运行测试：

```bash
cd /Users/macbock/Downloads/ShardX
unzip -l artifacts/archive/current/packages/desktop/windows/niuniu-<版本>-windows-x64.zip
(cd artifacts/archive/current/packages/desktop/windows && shasum -a 256 -c SHA256SUMS.txt)
```

正确结果应包含：

```text
PE32+ executable (GUI) x86-64, for MS Windows
...: OK
```

ZIP 内容还应包含 `msvcp140.dll` 与 `vcruntime140.dll`；发布前的构建脚本会检查这两个文件。

Windows 实机还应打开 EXE，创建或导入一个 workspace，启动浏览器，并确认
插件功能可用。便携 EXE 会把内置插件资源随程序带上，首次启动时释放到应用数据目录。

## 3. 正式 Release（同时生成 DMG 和 Windows 安装包）

正式发布使用 `.github/workflows/release.yml`。它在平台原生 runner 上构建：

| 平台 | 产物 |
| --- | --- |
| macOS Apple Silicon | `.dmg`、`.app.tar.gz` |
| Windows x64 | `.msi`、便携 `.exe` |
| Linux x64 | `.AppImage`、`.deb` |

### 通过 Git tag 发布

在确认代码已经合并到要发布的分支后执行：

```bash
cd /Users/macbock/Downloads/ShardX/ShardBrowser
git status --short
git tag v2.0.5
git push origin v2.0.5
```

`v*` tag 会自动触发 Release workflow。完成后，在 GitHub Releases 页面下载
对应的 DMG、MSI 或便携 EXE。

版本号应与 `package.json`、`src-tauri/tauri.conf.json` 中的应用版本保持一致。
发布新版本时，先修改版本号并提交，再创建对应 tag。

### 手动运行 Release workflow

也可以在 GitHub Actions 页面选择 `Release`，点击 `Run workflow`，填写 tag，
例如 `v2.0.5`。手动运行不会替代版本检查，tag 仍应指向正确的提交。

### 签名和公证

Release workflow 会检查以下 GitHub Actions secrets：

```text
APPLE_CERTIFICATE
APPLE_CERTIFICATE_PASSWORD
APPLE_SIGNING_IDENTITY
APPLE_API_KEY
APPLE_API_ISSUER
APPLE_API_KEY_P8
```

全部存在时，macOS DMG 会签名并提交 Apple notarization，成功后 stapling 并验证。
缺少任意一个时，workflow 仍会生成未签名 DMG。当前仓库没有 Authenticode
证书，因此 Windows EXE/MSI 可能显示 SmartScreen 警告。

## 4. macOS 本机手动生成 DMG

仅在 Apple Silicon macOS 上执行。它适合本机快速检查 DMG，不会创建 GitHub Release。

### 环境要求

需要安装 Node.js 24、Rust stable、Xcode Command Line Tools，并在仓库根目录执行：

```bash
xcode-select --install
node --version
rustc --version
```

### 执行

```bash
cd /Users/macbock/Downloads/ShardX/ShardBrowser
npm ci
npx tauri build --target aarch64-apple-darwin
```

DMG 输出在：

```text
src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/*.dmg
```

未签名或未公证的 DMG 首次打开时可能被 Gatekeeper 拦截。确认来源后，可执行：

```bash
xattr -dr com.apple.quarantine "/Applications/niuniu.app"
```

### 本机 DMG 校验

```bash
dmg="$(find src-tauri/target/aarch64-apple-darwin/release/bundle/dmg -name '*.dmg' -print -quit)"
test -n "$dmg"
hdiutil verify "$dmg"
shasum -a 256 "$dmg" > "$dmg.sha256"
```

## 5. 构建缓存和耗时

Windows 构建使用 Cargo registry、Git checkout 和 `src-tauri/target` 缓存，
并使用 `sccache`。第一次构建通常较慢；后续同一 Cargo.lock 的构建会明显缩短。
测试通过 `NIUNIU_TEST_MANIFEST=1` 触发 build.rs 重跑，因此 target 缓存必须在测试前保存；
不应把测试后的 target 当作普通 EXE 构建缓存。

每次修改 Rust 依赖、`Cargo.lock`、Tauri 配置或内置插件资源后，仍可能触发较长的
链接或重新编译。EXE 下载通常只需要几秒到几十秒，不是主要耗时来源。

## 6. 产物清理

`artifacts/` 只放本地下载结果。确认新文件校验通过后，可以删除旧归档、中间 ZIP、
`.DS_Store` 和空目录；保留当前 EXE、`SHA256SUMS.txt` 以及需要留存的最新 DMG。

不要删除源码目录、`src-tauri/target` 或用户 workspace 数据目录。

## 7. 常见错误

### 远程分支未包含当前提交

错误信息表示本地提交没有推送。执行：

```bash
git push origin "$(git branch --show-current)"
```

### `gh` 未登录或没有权限

```bash
gh auth login
gh auth status
```

### Windows 构建运行失败

先打开脚本输出的 Actions URL，查看失败步骤。不要连续重复触发；先确认是
依赖安装、Rust 编译、资源嵌入还是 artifact 上传失败。

### macOS 找不到 DMG

检查目标目录：

```bash
find src-tauri/target -path '*/bundle/dmg/*.dmg' -print
```

构建使用 `--no-bundle` 时不会生成 DMG；需要 DMG 必须运行完整的
`npx tauri build --target aarch64-apple-darwin`。

## 历史：2.0.6 前置代理同步修复

浏览器每次启动前主动同步授权端网络出口，不再等待 15 分钟定时续验。批量并发启动复用进行中的同步。联网失败保留离线授权与最近一次验证的网络配置，并显示提示；已验证的网络配置损坏时拒绝启动，避免静默转为本机直连。

“直连”表示未绑定配置级代理：全局出口启用后，实际链路为浏览器 → 前置代理 → 目标网站。已运行的浏览器需停止后重新启动才切换出口。运行列表依据进程启动时的真实路由显示“前置代理出口”，设置页显示已同步的代理启用状态与数量，不展示凭据。

本次修复包沿用现有归档目录：`artifacts/archive/current/packages/desktop/macos/niuniu-2.0.6-macos-arm64.dmg`。旧版本保留。授权服务 1.2.8 沿用 `current/packages/services/license-server/`；该服务更新补充启动同步日志 `trigger: launch` 及生效提示。客户端修复与现有 1.2.7 服务兼容。

## 交付归档整理规则（2026-10-19）

统一交付入口固定为 `artifacts/archive/current/`，历史平行目录已移至 `.artifacts-archive/`。桌面 DMG/EXE 保持在 `packages/desktop/macos/` 和 `packages/desktop/windows/` 分类目录；不按版本额外创建目录。当前桌面源码为 2.1.2，内置插件为 1.7.27。流程审计及构建校验见 `artifacts/archive/current/docs/`。

## 2.1.1 流程与逻辑修复

启动时先同步授权，避免合法续期后仍被旧本地过期状态拦截；同一配置启动使用互斥预留，避免并发启动争用用户数据；绑定代理缺失或本地代理文件损坏时停止启动，不转为直连；运行/准备中的配置不可删除，文件夹归档失败不会继续永久删除；修复 IPv6 代理和 TLS HTTPS 代理检测；签名授权响应上限覆盖合法最大证书及封装。完整回归记录见 `artifacts/archive/current/docs/DESKTOP-FLOW-AUDIT-2.1.1.md`。

## 代理引擎（2.1.0 起）

`prebuild` 自动运行 `scripts/prepare-proxy-engine.mjs`，校验并准备固定版本 sing-box 1.14.3。Mac ARM64、Windows x64、Linux x64 构建使用各平台原生引擎，EXE 内嵌运行文件；DMG 的 app 也包含 `resources/sing-box` 和 COPYING。直接执行 cargo 前请先运行该脚本。协议与全局/授权级配置见授权服务 README。
