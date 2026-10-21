# 网络验证回归

“验证”请求当前配置的公网出口 IP，毫秒数为成功的 IP 查询请求耗时（含连接、认证、TLS 和响应），服务失败后的回退等待不计入。若启用了软件的前置代理，验证使用与浏览器启动相同的代理引擎和代理链。验证不会保存表单。

## 后端

在 `src-tauri` 下执行：

```sh
cargo test --lib proxy::network_check_tests
```

覆盖 HTTP/SOCKS5 认证、SOCKS5 远程 DNS、IPv6 出口地址、HTTPS 经本地代理、服务失败回退和无效响应。全部使用本地测试服务。

真实公网 IP 请求需单独执行：

```sh
cargo test --lib proxy::network_check_tests::live_direct_ip_request -- --ignored --nocapture
```

## 界面

从项目根目录运行，需可用的 Playwright 和 Chromium：

```sh
node tests/network-check/browser.mjs
```

`PLAYWRIGHT_MODULE` 可指定 Playwright 模块入口；`PLAYWRIGHT_CHANNEL=chrome` 可使用本机 Chrome；`NETWORK_CHECK_SCREENSHOT` 可指定截图输出路径。

测试运行真实 React 组件并模拟 Tauri IPC，不读取或写入用户配置。覆盖新配置选择代理、直连、加载状态、旧响应丢弃、编辑代理字段、失败提示、批量验证和可用项筛选。
