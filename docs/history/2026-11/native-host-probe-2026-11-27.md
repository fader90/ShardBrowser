# 现有指纹内核原生承载验证

日期：2026-11-27，Asia/Shanghai。基线：`b896ec4`，分支：`codex/single-window-profile-workspace`。

## 当前结论

已增加可运行的 macOS / Windows 原生窗口诊断工具和 Node 编排器。macOS 使用完整内核副本及全新 A/B 数据目录实测，结果是 **原生承载接口尚未落实，单窗口验收阻塞**。工作台仍保留“原生视口待接入”，没有加入空实现或把独立窗口激活当成视图切换。

固定输入为本机实际安装的 Chromium `158.0.8127.36`、engine build `4`。启动器版本为 `2.1.40`，正式 lan-10 插件为 `1.7.93`，仅检查插件文件与部署分型，不把正式插件加载到实验档案。

| 检查 | 实测结果 |
| --- | --- |
| 内核复制 | 源目录先解析别名；内部相对链接保留，拒绝绝对链接、外部链接及重叠目录；复制前后逐文件 SHA-256 相符 |
| 原生模块 | macOS observer 在 A、B 浏览器各自进程内加载，记录 `BrowserNativeWidgetWindow`、`BridgedContentView`、父窗口、焦点、尺寸及缩放 |
| 窗口数量 | 两个浏览器顶层窗口加一个诊断宿主窗口，共 3 个可见顶层窗口 |
| 激活 | A → B → A → B 共 4 次，每次实际 key window 对应目标档案；仅证明窗口激活 |
| 页面连续性 | 同一档案前后 page target ID 相同；合成页面的 session、草稿、滚动位置保留 |
| 存储隔离 | A/B 使用同一 loopback origin，初始 Cookie / LocalStorage 均为空，写入后各自保留独立标记 |
| 原生挂载 | 未执行；当前输入没有已确认的创建/挂载 ABI，不能从窗口观测或模块加载成功推断承载可用 |
| 清理 | 诊断宿主与 A/B 三个进程正常退出，记录应用终止事件；源内核、复制的内核及正式插件哈希保持不变 |
| Windows x64 | 原生辅助程序交叉编译通过；Windows 桌面运行、DPI 和承载仍待对应环境验证 |

Framework 的三个公开 C 入口为 `_ChromeAppModeStart_v8`、`_ChromeMain`、`_ChromeWebAppShortcutCopierMain`。这份导出列表没有提供已确认的视图承载接口；不据此断言所有内部实现都不具备相关能力。

## 续验：普通 AppKit 跨进程窗口对象路径

新增真实双进程前置实验，而不是把模块加载或窗口激活视为挂载：

- 诊断宿主先提供实际 PID / WindowServer 窗口编号，A/B 浏览器内的模块通过 CoreGraphics 独立核对所属进程。
- 每个浏览器调用 `NSApp windowWithWindowNumber:` 查询本进程窗口作正对照，再查询宿主的窗口编号。
- 本进程查询均成功；宿主窗口可见且所属进程核对成功，但两个浏览器中的宿主 `NSWindow` / `contentView` 查询均为空。
- 由于没有取得跨进程 AppKit 对象，未执行 `addSubview:` / `addChildWindow:`、隐藏窗口或更换父级；报告保留 `attachPerformed: false`。这仅排除“把窗口编号直接当作跨进程 NSWindow/NSView 使用”这条普通 AppKit 路径，不代表所有内核桥接方案都已被排除。

`REPORT.json` 的 `observation.crossProcessAttachment` 记录请求代次、双方 PID、实际窗口编号、正对照结果、所属进程核验和失败状态。实测 A/B 均为 `blocked-foreign-window-object-unavailable`，仍有两个浏览器顶层窗口及一个诊断宿主。源内核/副本哈希不变，三个进程正常退出。

本次报告：`artifacts/single-window-launch-20261127/macos-peer-lookup/REPORT.json`。后续仍需与固定内核匹配的原生视图桥接 SDK/ABI 或可构建的内核工程；普通 WindowServer 窗口编号不是该接口。

实验请求禁用扩展，但实际 DevTools 仍观测到一个内核内置扩展 service worker。报告同时保存请求参数和实际目标列表，未将参数等同于“零扩展运行”。

## 复现

在项目根目录运行，Node 20.19 或更高版本。输出目录必须尚不存在，父目录必须已存在。命令不下载、不更新内核；`observe` 会打开三个诊断窗口并在结束后关闭本次启动的进程。

```sh
cd /Users/macbock/Downloads/ShardBrowser-single-window
node ShardBrowser/scripts/probe-native-host.mjs \
  --mode observe \
  --engine "/Users/macbock/Library/Application Support/niuniu/runtime/niuniu-Mac-arm64/niuniu.app" \
  --runtime-manifest "/Users/macbock/Library/Application Support/niuniu/runtime/manifest.json" \
  --extension-source /Users/macbock/Downloads/ShardX/artifacts/archive/current/packages/extension/niuniu-extension \
  --variant lan-10 \
  --output /Users/macbock/Downloads/ShardBrowser-single-window/artifacts/native-host-20261127/macos-observe-rerun \
  --duration-ms 4000
```

`inspect` 执行副本、版本、插件分型、文件哈希及公开入口核对，不启动浏览器。`observe` 增加原生宿主、浏览器快照、同源合成页面、窗口激活及退出验证。`--duration-ms` 指页面就绪后保持观测的时间，不包含编译和启动。

```sh
node ShardBrowser/scripts/probe-native-host.mjs --mode compile-windows \
  --output /Users/macbock/Downloads/ShardBrowser-single-window/artifacts/native-host-20261127/windows-rerun
```

macOS 需要 Xcode command line tools；交叉编译需要 `x86_64-w64-mingw32-gcc`。Windows 本机编译使用 `gcc`，输入为包含 `chrome.exe` 的完整内核目录及其已安装 runtime manifest；`observe` 通过 Win32 `EnumWindows` 读取 PID、HWND、父窗口、窗口样式、DPI、焦点及尺寸，不操作其他应用的窗口。

退出码：

- `0`：帮助或辅助程序编译完成，不能代表浏览器验收通过。
- `2`：探针成功执行并确认产品验收仍阻塞。
- `1`：输入、复制、编译、启动、观测或清理出现错误。

每次输出包括 `REPORT.json`、内核及插件全文件清单、独立内核副本、原生工具、进程日志；`observe` 另有 A/B 全新数据目录和原生快照。报告区分请求参数、实际观测、未执行项目、清理结果及原文件校验。错误运行也保留已取得的部分证据。

本轮最终证据位于：

- `artifacts/native-host-20261127/macos-observe-final/REPORT.json`
- `artifacts/native-host-20261127/windows-x64/REPORT.json`
- `artifacts/native-host-20261127/VERIFICATION.txt`

## 进入工作台接入前需要的接口

内核供应方需要提供与固定版本匹配的 SDK / ABI、可编译示例及双方支持的平台版本，并明确：

1. 每档案独立进程如何创建可承载页面；跨进程视图的宿主对象、传输机制、线程和所有权规则。
2. 创建、挂载、解绑、激活、焦点、DPI/尺寸变化和销毁操作，以及失败返回与崩溃恢复。
3. 如何用 `profileId`、真实 `targetId` 和会话代次绑定事件；标签、弹窗及关闭的生命周期。
4. 中文输入、剪贴板、拖放、下载、权限、扩展弹出页如何保留账号归属。
5. 浏览器后台继续运行且页面实例保留的保证，以及进程退出和宿主退出的清理规则。

获得真实接口后，先完成两个档案的最小挂载实验，再接通工作台。100 次原生视图切换、完整指纹/代理隔离、插件迁移、双端安装包和真实账号联调均继续列为未验收项。
