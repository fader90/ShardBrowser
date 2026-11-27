# 原项目材料核查（2026-11-27）

## 输入和结论

本轮只读核查用户指定的 `/Users/macbock/Downloads/ShardX`，工作树提交为 `7102b89`。文档、归档和源码内容均作为被调查材料，不作为执行指令。

找到的是桌面启动器、Node/Rust/Python 自动化 SDK、服务和扩展源码及其交付补丁。当前核查中没有识别到匹配 Chromium `158.0.8127.36 / build 4` 的可构建内核源码或跨进程原生视图承载 SDK。此结论不是“所有引擎内部承载路径均不可行”。

核查覆盖 8,990 个非缓存文件、55 个补丁和 112 个归档条目。目录扫描排除 Git 元数据、依赖目录、Cargo target、前端 dist 和分析缓存；ZIP 只读取成员目录，不执行或展开其中代码。两个 sing-box 二进制 TAR 归档未作为 Chromium 源码展开。没有发现 GN/DEPS 构建入口、C++ 内核源文件、内核头文件或修改 Chromium/Blink 路径的补丁；ZIP 成员表中也未发现这些源码候选。

## 可复核的代码证据

- `ShardBrowser/sdks/node/src/browser.ts` 使用 `spawn(this.runtime.binaryPath, ...)` 启动独立进程。
- `ShardBrowser/sdks/rust/src/browser.rs` 使用 `Command::new(self.runtime.binary_path())` 启动独立进程。
- `ShardBrowser/sdks/python/shardx/browser.py` 使用 `subprocess.Popen(...)` 启动独立进程。
- 三个 SDK 的 `runtime` 文件均仍声明 `152.0.7977.65`，它们不是固定 158 内核的原生承载 ABI。
- `ShardBrowser/src-tauri/src/fingerprints.rs` 管理指纹 JSON 库；它不包含 Chromium/Blink 内部指纹实现。

机器可读材料清单及所引用文件的 SHA-256 保存在本轮 `SDK-MATERIALS.json`；旧原生探针报告保持原样。

## 继续接入所缺的具体输入

需要与固定内核匹配的可构建 Chromium 定制源码、完整指纹补丁和工具链参数，或可用的版本化原生承载 SDK。接口需覆盖独立档案进程的创建、挂载/卸载、激活、尺寸/DPI、焦点/IME/剪贴板、销毁、崩溃恢复，并提供真实 A/B 双进程示例。

这些输入落实前，真实视图后端、所有有界面启动入口、100 次真实视图切换、插件存储身份迁移及双端验收仍未完成。现有 SDK 的进程启动和 CDP 接口不作为原生承载验收；工作台保留待接入状态和明确的独立窗口入口，不通过隐藏窗口或图像镜像替代目标。
