# Windows 原生工作台

Windows 后端以有头模式启动各档案 Chromium，将真实 HWND 改为工作台的 WS_CHILD 子窗口。网页继续由该档案的 Chromium 渲染和接收输入；账号保持独立进程、数据目录、指纹、代理和扩展。启动时使用最小化窗口，完成子窗口挂载、会话验证及 CDP 初始化后才发布 ready 状态。macOS 合成层桥接使用无头模式；Windows 的真实 HWND 不使用 `--headless`。

共享控制层位于 `ShardBrowser/src-tauri/src/native_host/workspace.rs`。Windows 窗口生命周期在 `windows.rs`，键盘策略在 `windows_model.rs`；macOS 的合成层桥接保持原有平台实现。

## 行为

- 原生容器随工作台视口调整位置、尺寸与 DPI；Chromium 自带工具栏由容器裁剪，工作台提供标签页及地址栏。
- 裁剪边距来自当前可见内容代理窗口的实际边界，随窗口维护更新；不会依赖启动阶段可能尚未完成调整的 JavaScript 视口尺寸。
- 账号切换先隐藏旧视图，新会话提交尺寸后再显示。隐藏档案继续运行；启动并发由资源门控决定，低资源主机使用串行启动。
- 物理内存通过 Windows API 直接读取，工作台资源探测不再启动 WMIC 子进程，也不依赖该命令是否安装。
- 原生窗口维护只接管绑定 PID 的 Chromium 内容窗口，并核对 HWND 归属；页面弹出的新窗口由现有扩展合并到原标签条，保留页面状态。
- Windows 快捷键只在当前工作台的 Chromium 子窗口拥有焦点时接管。Ctrl+L/T/W/R/D、缩放和前进后退连接工作台控制；复制、粘贴、撤销、输入法及其他页面按键继续由 Chromium 处理。
- 点击原生子窗口时，容器将键盘焦点交给当前 Chromium HWND；隐藏视图及其他应用拥有前台窗口时不会获取焦点。
- 上传对话框由工作台作为父窗口；网页 alert、confirm、prompt 使用工作台原生模态框。提示期间暂时隐藏对应 Chromium 子窗口，在 CDP 确认处理结果后恢复，避免重复提示及嵌入窗口的激活问题。关闭档案后，旧提示的结束回调不会改变新会话的显示状态。
- 关闭最终标签页停止该档案；退出沿用 Windows Job Object 和进程跟踪器释放整个子进程树。账号数据不参与清理。

## 构建与验证

在 `ShardBrowser/` 下运行：

```sh
npm run test:windows
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

在 Windows 本机打包：

```powershell
npm run package:win:local
```

在 Apple Silicon Mac 交叉打包本地 9000 版本：

```sh
node scripts/package-single-window-preview.mjs \
  --variant local-9000 --platform windows \
  --extension-source ../shardx-web-assistant-local --build
```

脚本的默认输出位于 `artifacts/current/packages/windows/<当前版本>/`；当前正式分发入口为 [2.1.68-plugin-1.8.5](../artifacts/current/packages/windows/2.1.68-plugin-1.8.5/)，目录名与版本、构建来源需要一起核对。便携版必须解压整个 ZIP 后启动，保留旁边的 `WebView2Loader.dll`。浏览器内核沿用设置页安装流程，也支持构建时用 `--native-engine-lock` 捆绑完整 Windows 内核；可移动的文件锁及 native-host-preview.json 会一并进入 ZIP。

Windows 原生测试包含真实子进程 HWND 挂载、窗口归属、隐藏及回收测试，须在 Windows 运行测试可执行文件。macOS 上的交叉编译和协议单测只证明构建及相应逻辑；鼠标、滚轮、中文输入法、多屏 DPI、下载、扩展弹层和 Chromium 实际窗口仍需要 Windows 桌面验收。现有验证结果见 [N100 启动与切号记录](../artifacts/history/2026-12-02/n100-startup-screen-20261202/VERIFICATION.txt)和[后续聊天滚动记录](../artifacts/history/2026-12-02/n100-chat-scroll-15-20261202/VERIFICATION.txt)；其中的交叉编译、模拟页面与真实硬件验收分别记载，不混作同一种验证。
