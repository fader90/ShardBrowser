# macOS 原生合成层桥接实施与实测

日期：2026-11-27（Asia/Shanghai）
分支：`codex/single-window-profile-workspace`；实施基线：`67f1718`。

## 本阶段结果

继续采用原设计的定制 Chromium，不更换引擎。固定实验内核为 `158.0.8127.36 / build 4`，复用已有的隔离副本；351 个文件/链接条目在实验前后均匹配文件锁，没有升级、重签内核或再复制内核。

**已证明原生网页合成层可以跨进程显示和切换；尚未证明真正的单窗口生命周期。** 新探针不使用 Canvas、截图传输、系统 WebView 或 CDP Input 作为页面承载。截图只用于实测取证；CDP 只用于本地测试页设置与状态观察。

本轮原生实验完成 **100 次 A/B 图层重绑定**，不是启动器界面的账号选择计数。每次都记录真实进程、会话、context ID、宿主确认、WindowServer 清单、截图像素和页面状态。准备输入所需的两次绑定不计入 100 次。

| 实测项目 | 结果 |
| --- | --- |
| A/B 独立 Chromium 主进程及用户目录 | 通过 |
| 100 次真实原生图层重绑定、逐次 A/B 像素核验 | 通过 |
| 持续画面更新、页面实例 UUID、草稿及滚动位置保留 | 通过 |
| 同源 Cookie、LocalStorage 初始为空且分别属于 A/B | 通过 |
| Cocoa `insertText:replacementRange:` 实际写入 `中文-A` / `中文-B` | 通过 |
| 外档案/旧会话输入和宿主请求被拒绝 | 通过 |
| 暂停测试源进程后，心跳过期触发图层脱离 | 通过 |
| 恢复源进程后重新挂载，页面状态不丢失 | 通过 |
| 原层级、输入视图类和窗口代理恢复；原窗口截图及页面状态核验 | 通过 |
| 主浏览器窗口数量始终为 1（包括隐藏主窗口） | **未通过：每次仍有两个隐藏的源浏览器主窗口，另有一个实验宿主** |
| 整体单窗口/生产接入验收 | **未通过** |

Windows 原生承载、完整 OS 中文输入法候选窗、物理键鼠转发、剪贴板、缩放/尺寸同步、弹窗/权限/下载/扩展归属、崩溃恢复和真实代理/指纹隔离不在以上通过项中。心跳暂停恢复不等于崩溃恢复。探针关闭了扩展，既不迁移真实档案，也不据此宣称插件身份和离线队列迁移完成。

## 实现路径

- `ShardBrowser/scripts/native-host/probe-macos-layer-bridge.m`：同一源码分别编译为 AppKit 宿主和实验观察动态库。观察器只载入被文件锁固定的隔离内核。
- 观察器定位实际 `BrowserNativeWidgetWindow`、`RenderWidgetHostViewCocoa` 及源根图层，创建新的 `CAContext`，把源根图层交给它导出；宿主使用 `CALayerHost` 挂载该 context。
- 宿主根据实际网页 viewport 裁切并缩放，不重复显示原 Chromium 工具栏。私有系统接口仅用于固定版本可行性实验，不视为已交付的稳定引擎 ABI。
- 焦点桥接取决于宿主实际激活状态、key window、WindowServer 中的进程归属及新鲜心跳。实验按实例临时覆盖 Chromium 输入视图的 key-tracking 方法，退出时恢复原类；不是始终返回真。
- 原生命令与图层描述绑定 profile、pid、session、generation；拒绝非有限坐标、布尔型数字、过期描述、越界 context 和旧序列。失联源图层会脱离宿主。
- `ShardBrowser/scripts/probe-macos-layer-bridge.mjs`：编译、双档案测试页、100 次切换、像素核验、输入/心跳/恢复测试和 JSON 报告。
- `ShardBrowser/scripts/tests/native-layer-bridge.test.mjs`：16 项回归，包括两种原生编译路径和真实进程窗口清单。构造测试数据只用于判断器单元测试，不作为产品承载证据。

生产 `native_host.rs` 保持 `available=false`，原独立窗口入口保留。待接入原因已更新为实际的原主窗口生命周期及完整输入阻碍，避免继续把已验证的图层显示描述为完全没有进展。前端 IPC 字段和服务协议未改变。

## 保留的失败实验

- 最初直接复用原 GPU context 没有得到稳定网页画面；最终采用新 `CAContext` 导出源根图层。
- 最初输入方法调用得到 ACK，但网页未收到文字；修正实际宿主焦点到 Chromium key-tracking 的传递后，中文才进入 textarea。
- 早期 PNG 判色使用了不正确的校准 RGB 转换，造成像素误判；现在由 ImageIO 解码并转换到 sRGB，再计算实际 RGBA 摘要。没有修改判色目标来掩盖失败。
- 原窗口普通关闭、one-shot 关闭、私有销毁和 WindowServer release 实验均未证明清除所有源主窗口。
- 延迟 NSWindow 初始化实验超时：没有得到有效导出层；报告退出码为 1。
- 新 headless 模式实验可以显示原生图层和写入中文，但 WindowServer 仍发现两个隐藏源主窗口。该模式没有通过单窗口验收；两次切换不足以验证同档案持续帧更新。
- `run-06` 的心跳通过值曾因 Objective-C 将附着状态编码为数字 0/1 而判失败；已改为原生 JSON 布尔值，并在最终 `run-100` 重验通过。历史报告原样保留。
- 并发桌面回归中，旧 AppKit 测试曾在 WindowServer 尚未公布窗口归属时发出单次跨进程查询，随后又出现一次超时。诊断副本保留了真实窗口和归属清单；测试现在同时等待 AppKit 与 WindowServer 就绪，仍严格核验所属 PID、真实窗口对象查询和正常退出。最终完整桌面回归串行执行，避免不同测试争抢系统焦点。
- 较早完整 Node 回归为 129 通过、1 跳过。后续串行回归中 AppKit 通过，但两项 WebKit 界面测试超时；诊断确认页面加载完成而 `document.visibilityState=hidden`，系统报告 `CGSSessionScreenIsLocked=true`。这些后续失败保留，不计为通过，需要解锁桌面后再验。没有关闭测试或伪造可见状态。

这些结果只排除了已运行的具体方法，不宣称所有可能的内部接口都不可行。

## 复现和报告

仓库根目录运行（沿用已有隔离内核，不新增副本）：

```sh
export PATH=/Users/macbock/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:$HOME/.cargo/bin:$PATH
node --test ShardBrowser/scripts/tests/native-layer-bridge.test.mjs
node ShardBrowser/scripts/probe-macos-layer-bridge.mjs \
  --engine-lock artifacts/engine-hosting-intake-20261127/baseline-engine/ENGINE-LOCK.json \
  --output artifacts/native-layer-bridge-20261127/new-run \
  --cycles 100 --retire-source-windows
```

输出目录必须尚不存在。`--retire-source-windows` 是显式关闭源窗口的实验开关，不会把隐藏主窗口当作合格实现；默认不关闭。`--no-capture` 只能省略截图，不能得到像素验收。

退出码：`0` 仅用于帮助；`1` 为实验执行失败；`2` 表示实验执行完毕但产品验收未完成。自动化不应将退出码 2 转为生产可用。

本轮证据目录：

`/Users/macbock/Downloads/ShardBrowser-single-window/artifacts/native-layer-bridge-20261127/`

关键文件为 `run-100/REPORT.json`、`RUN-100.log`、`headless-01/REPORT.json`、`deferred-01/REPORT.json`、`NODE-TESTS.txt`、`RUST-TESTS.txt` 和 `UI-BUILD.txt`。其中旧报告和变更后回归日志分别留存；最终命令/退出状态、源码补丁与副本回退结果汇总于 `VERIFICATION.txt`。

## 接下来的依赖顺序

1. **先解决无额外源主窗口的视图生命周期。** 若继续基于现有二进制调查，必须用 WindowServer 全量清单证明没有遗留或重建的源主窗口，不能只检查可见窗口或历史窗口 ID。
2. 生命周期成立后才接正式 Rust 适配层；实现真实物理输入、IME、坐标/尺寸、激活、销毁和异常回收，再联通地址栏、标签及通知定位。
3. 随后在停止的档案副本上验扩展 ID、绑定和离线队列，分别核对 lan-10/lan-192 正式打包输入。当前探针不开放旧档案迁移。
4. macOS 完整功能验收后再更新独立预览包；Windows 必须在对应环境验证原生承载及生命周期。当前旧预览包没有自动变成已接入版本。

Cargo target 继续指向 `/Users/macbock/Downloads/ShardX/ShardBrowser/src-tauri/target`。本轮没有新增 worktree 或重复 Cargo 打包缓存；实验文件仅为小型探针、测试档案、截图和报告。
