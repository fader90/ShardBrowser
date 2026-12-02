# 实验内核锁定与供应方接入

日期：2026-11-27（Asia/Shanghai）。接续基线为 `b05f5a4`。

## 本阶段实现与边界

修订方向是保留现有定制内核，允许新增承载实验 build，向原供应方取得匹配的 SDK 或包含完整定制补丁的可构建源码。当前仍未收到这些材料，真实单窗口接入没有完成。

本阶段新增可运行的独立实验准备工具，以及启动器实际使用的文件锁校验。它们解决版本漂移、自动更新和实验输入混用，不实现未知 ABI，也不会将内核复制成功、模块加载或启动器布局测试当作承载成功。

## 准备独立实验

在项目 `ShardBrowser` 目录运行；输出目录必须不存在，父目录必须已存在：

```sh
node scripts/prepare-engine-experiment.mjs \
  --engine "/Users/macbock/Library/Application Support/niuniu/runtime/niuniu-Mac-arm64/niuniu.app" \
  --runtime-manifest "/Users/macbock/Library/Application Support/niuniu/runtime/manifest.json" \
  --platform macos \
  --output "/Users/macbock/Downloads/ShardBrowser-single-window/artifacts/engine-hosting-intake-20261127/baseline-engine"
```

默认固定 Chromium `158.0.8127.36` / build `4`。供应方实验 build 到位后，使用其独立目录和对应 manifest，并显式传入 `--build <供应方实际构建标识>`；不允许顺带升级 Chromium 基线。

工具核验 manifest、实际应用版本、可执行文件和全部文件哈希，保留内部相对符号链接，拒绝外部链接及源目录重叠。原内核不写入、不签名、不启动。Windows 输入为包含 `chrome.exe` 和版本 manifest 的完整目录，使用 `--platform windows`；文件锁本身仍须在匹配的 Windows x64 环境验证。

输出包括：

- `ENGINE-LOCK.json`：平台、架构、实际输入的版本／build、相对引擎目录、可执行文件及全文件清单。
- `SOURCE-MANIFEST.json`：准备时读取的原始运行时描述。
- `SUPPLIER-REQUEST.json`：与当前输入关联的供应方交付要求；状态明确为尚未发送、材料未交付。
- `REPORT.json`：复制结果、原件及副本完整性、输入哈希与产品阻塞状态。

退出码 `0` 仅表示准备工具成功；`nativeHostingAvailable` 始终为 `false`。输入或复制错误返回 `1`，复制阶段失败时保留错误报告，不清除部分证据。

## 启动器使用实验锁

将 `NIUNIU_ENGINE_LOCK` 设置为生成的 `ENGINE-LOCK.json` 绝对路径，再启动同一进程环境下的预览启动器。例如在 `ShardBrowser` 目录：

```sh
NIUNIU_ENGINE_LOCK="/Users/macbock/Downloads/ShardBrowser-single-window/artifacts/engine-hosting-intake-20261127/baseline-engine/ENGINE-LOCK.json" \
  npm run tauri dev
```

- 锁优先于浏览器自定义路径、运行时缓存和系统浏览器猜测路径。每次解析都验证平台、架构、完整目录、符号链接、文件大小与 SHA-256。
- 锁无效或内核文件变化时直接返回错误，不悄悄回退到其他内核。未设置该变量时维持原有行为。
- 启用实验锁后，运行时状态不请求远程清单，不提供更新；安装和强制更新入口在下载或写入前拒绝操作。启动时自动指纹迁移被跳过，通知组件也不再改签实验内核。
- GPU 能力缓存同时绑定实验锁的 SHA-256，避免同 Chromium 版本的不同实验 build 共用旧 ANGLE 探测结果；切回非实验模式也不会沿用实验缓存。
- 该模式不下载指纹库、不改变原档案，也不代表已完成 UI 接入。现有预览数据若尚未准备指纹库，首次运行门控会显示安装被锁定的错误；不得伪报指纹已安装来绕过门控。
- `workspace_info.single_window` 保持不可用；有效锁显示被验证的实验版本，无效锁显示 `engine_lock_invalid`。文件锁不是供应方签名、补丁来源证明或承载能力握手。

## 材料到位后的下一关

供应方须交付版本化 ABI、匹配平台的 SDK 或可构建源码、完整指纹补丁、构建工具链与可运行双档案示例。接口覆盖创建、挂载／解绑、激活／焦点、尺寸／DPI、中文输入／剪贴板、销毁／崩溃事件，以及标签、弹窗、权限、下载与扩展归属。

先在一个诊断宿主中验证两个独立档案进程，记录真实原生视图所属关系，证明没有额外或隐藏的浏览器主窗口；再执行 100 次切换及状态保留测试。此关通过后，才将现有 `native_host` 门控替换为实际后端，并统一工作台、列表、批量、同步和有界面 API 启动入口。当前旧入口仍是独立窗口模式，不计入单窗口验收。

## 验证入口

```sh
node --test scripts/tests/engine-experiment.test.mjs
cd src-tauri
cargo test --lib
NIUNIU_ENGINE_LOCK="/绝对路径/ENGINE-LOCK.json" \
  cargo test --lib engine_lock::tests::external_lock_resolves_without_updates_or_native_hosting_claims -- --ignored --nocapture
```

最后一项默认忽略，必须显式提供真实内核锁后单独运行；它核对 Node 生成的清单与 Rust 校验结果、实际启动路径、更新禁用和原生启动仍拒绝的行为，不启动浏览器窗口。
