# macOS 原生单窗口预览

## 实现

- 固定 Chromium `158.0.8127.36 / build 4`；锁定整个独立实验内核目录，不升级、不重写原版。
- 独立档案仍使用独立 Chromium 进程、数据目录及原启动配置。共享的只是工作台主窗口。
- 自有原生桥将实时合成层挂入工作台 NSView。源浏览器主 NSWindow 延迟分配且排除窗口菜单，实际 `windowNumber` 必须为 `-1`。
- 该路径不是截图、Canvas、WebView 或“隐藏多个已存在的主窗口”。截图只用于测试证据。
- 统一标签栏、地址栏、档案侧栏；支持导航、新建/关闭标签、激活档案、原生输入和尺寸同步。
- 命令及视图尺寸更新同时校验档案、viewId 和会话；原生输入另校验 targetId。失联图层脱离，最后标签关闭时停止档案，退出时释放本适配器持有的进程及视图。
- 仅在签名预览资源指定已验证锁文件时启用；其他内核及 Windows 保持待接入状态。

## 已取得与未完成的验证

`artifacts/native-windowless-20261127/native-scroll-01/REPORT.json` 记录较早版本的四次原生切换、中文组合文本、点击、滚轮、页面/草稿/滚动保持、存储隔离、失联恢复及源窗口未分配证据。它不是最终版本或完整产品的百次验收。

`native-100/REPORT.json` 记录失败的百次验收尝试：桌面锁屏、宿主无焦点，错误为 `Host input was not routed to the active native view`。该报告保留失败，不转为通过。

最终代码的构建和回归结果见同目录 `VERIFICATION.txt`。完整验收仍需：

1. 解锁桌面后运行嵌入 NSView 的百次探针。
2. 实际 Tauri 工作台中验证 A/B 百次切换、系统中文输入法候选、剪贴板、缩放、尺寸、崩溃恢复与退出重开。
3. 验证代理出口、指纹隔离、下载、权限、登录/扩展弹窗归属和通知定位。
4. 在停止的档案副本中验证原插件 ID、账号及离线队列，再开放旧档案迁移。
5. Windows 原生承载实现及 Windows x64 实机验收。

## 重现实验

仓库根目录运行（输出目录必须尚不存在）：

```sh
node ShardBrowser/scripts/probe-macos-layer-bridge.mjs \
  --engine-lock artifacts/engine-hosting-intake-20261127/baseline-engine/ENGINE-LOCK.json \
  --output artifacts/native-windowless-20261127/embedded-final-100 \
  --windowless --embedded --cycles 100
```

脚本不会解锁桌面。报告中的 `productionReady` / `singleWindowAccepted` 不因局部实验通过而自动开放。

## 打包与缓存

`package-single-window-preview.mjs --native-engine-lock` 将绝对锁文件位置写入独立预览包。该包依赖保留的实验内核目录，不是包含内核的可迁移安装包。移动目录后须重新打包。

macOS 原生适配器随构建编译；包内扩展由显式 `--variant lan-10|lan-192` 和 `--extension-source` 决定，输入文件、源码与内核哈希写入 `PREVIEW-INPUTS.json`。打包期间源码或内核改变即拒绝验收该包。

Cargo 继续通过 `ShardBrowser/src-tauri/target` 软链接复用 `/Users/macbock/Downloads/ShardX/ShardBrowser/src-tauri/target`；不新建编译缓存或复制该缓存。交付源码归档也不包含缓存、内核、用户档案和密钥。

## 回退

本阶段 `ROLLBACK.sh` 只恢复清单内且仍与交付哈希匹配的源码；遇到后续修改先终止，不覆盖。验证在独立小副本完成，不更改当前工作区。原有 `README.md`、`docs/README.md`、`docs/artifacts-guide.md` 不在回退清单内。
