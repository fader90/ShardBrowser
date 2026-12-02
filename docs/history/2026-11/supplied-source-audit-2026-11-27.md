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

## 官方上游在线核查

根据用户补充的官方仓库 `https://github.com/ProxyShard/ShardBrowser`，本轮直接读取 Git 远端和 GitHub API，而非仅依赖本地材料。2026-11-27 查询到公开分支只有 `main`，提交为 `254896c2ff769e5c9be20201dca74152d84fd80b`；22 个标签和 22 个公开发布均已列出，分页响应没有下一页。最新公开发布为 `v2.1.6`，发布时间为 2026-11-20。

递归树返回 1,996 个条目且未截断。每个条目的路径、mode、类型和对象 SHA 与本地缓存的该提交逐一匹配，差异为 0。API 顶层 `sha` 字段返回提交号，与本地 tree 对象号不同；这里不以该字段证明树一致性，而以全部递归条目比较为准。

检查结果：

- 上游 `README.md:929–932` 明确将定制 Chromium 描述为从 CDN 下载的闭源二进制，并说明其源码未公开。启动器的 MIT 源码与定制内核源码不是同一交付物。
- 当前树和全部 22 个标签的文件清单中，未发现 `.cc/.cpp/.h/.hpp/.patch/.diff/.gn/.gni`、`DEPS`、子模块或 LFS 配置入口；结合公开说明，没有识别到可构建的定制内核或其指纹实现补丁。
- 170 个发布附件的名称、尺寸、摘要和发布说明已核查，内容类别为启动器、团队服务及更新元数据；未发现命名为内核源码、补丁或承载 SDK 的附件。本轮没有下载和解包这些二进制附件；GitHub 自动生成的源码包对应上面已核查的启动器标签树。
- 上游 Node/Rust/Python SDK 仍分别通过 `spawn`、`Command::new`、`subprocess.Popen` 启动独立浏览器进程，再连接 CDP。与本地旧副本不同，上游 SDK 的默认 Chromium 已是 `158.0.8127.36`；版本匹配不代表提供视图挂载 ABI。
- `src/widgets/LiveView/LiveView.tsx:129–130` 明确说明它逐帧镜像独立浏览器窗口；实现使用 Canvas 和帧事件，不符合本项目原生单窗口验收。
- `src-tauri/src/process/close.rs` 的 Windows `HWND` 使用点用于查找所属浏览器窗口并发送关闭消息，不是创建或挂载子视图接口。

上游 `runtime.json` 的通用版本为 `158.0.8127.36 / build 4`，但 macOS、Windows 分平台版本已声明 `158.0.8127.37`。本轮只读核查，不下载或安装新版内核，继续保持实验锁固定的 `.36 / build 4`。

原始 API 响应、HTTP 查询时间、完整树比对、标签清单、关键源码副本及 SHA-256 保存在：

`/Users/macbock/Downloads/ShardBrowser-single-window/artifacts/upstream-hosting-audit-20261127/`

机器可读结论文件为该目录下的 `UPSTREAM-REPORT.json`；这是一份材料核查报告，不是原生视图承载通过报告。

## 结论与剩余验收

用户指定的本地原项目和官方公开仓库均已核查；本轮据此收束材料调查，不再重复要求用户寻找同类文件。公开仓库没有补齐真实原生承载所需路径，不能把自动化 SDK、启动器源码或画面镜像当作该路径已实现。

材料核查时，macOS 真实单窗口接入仍为阻塞；当时的探针仅排除了普通 AppKit 跨进程窗口查找/挂载路径，不构成对全部引擎内部方案的否定。后续已实现新的原生合成层桥接，并完成 100 次实际图层切换、中文提交文本及心跳恢复实测，见 [原生合成层桥接实施记录](native-layer-bridge-2026-11-27.md)。该实验仍保留两个隐藏源主窗口，真正单窗口验收尚未通过，不解锁生产承载。Windows 实机、完整输入/代理/指纹/崩溃验收、插件存储身份迁移及双端验收仍未完成。

生产工作台保留明确的待接入状态和独立窗口入口；不通过隐藏多个顶层窗口或图像镜像替代目标。当前源码核查不会自动解锁启动检查，也不会迁移真实账号或修改档案。

打包继续共用 `/Users/macbock/Downloads/ShardX/ShardBrowser/src-tauri/target`。此前重复缓存合计约 29.3 GiB 的目录占用已清理，不能将此数字直接解释为 APFS 实际释放的物理空间。本轮没有新增 checkout、内核副本或编译缓存。
