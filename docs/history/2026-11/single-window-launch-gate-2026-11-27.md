# 单窗口启动门控

日期：2026-11-27（Asia/Shanghai）。分支：`codex/single-window-profile-workspace`。

工作台的主启动入口现在只允许调用原生承载适配层。固定内核 `158.0.8127.36 / build 4` 尚未提供经过验证的跨进程视图创建、挂载、激活、输入、尺寸调整和释放 ABI，因此后端在创建浏览器进程前返回明确错误，避免单窗口操作意外生成第二个顶层窗口。

工作台同时保留显式的“备用：独立窗口启动”入口，供现有功能继续使用。该入口不计入真实单窗口验收；只有供应方提供匹配内核版本的原生承载 ABI 后，`single_window.available` 才能变为 `true`，主入口才会放行。

`workspace_info` 现在返回：

- `view_transport: "engine_native_abi_pending"`
- `single_window.available: false`
- 固定引擎版本、build 和阻塞原因

验证覆盖：

- Rust 原生承载门控单测：不可用状态和拒绝启动均通过。
- 工作台 DOM：单窗口按钮在能力未满足时禁用，独立窗口入口显式可见。
- macOS WebKit：统一外壳仍保持单一工作台窗口，测试夹具不会启动浏览器进程。
