# niuniu 2.1.12 导入后启动崩溃检查

检查日期：2026-10-23。初始检查基于 main / 7c58ab0；修复在当前工作区完成，未修改已安装内核或原账号数据。

## 结论

Mac 启动失败已定位到内核品牌替换误覆盖字符串常量，与所检查 ZIP 的完整性无关。Windows 使用相同函数，也存在同类缺陷。代码现已限制替换范围、更新双端品牌标记，并覆盖配置删除后的选中状态回收。

## 备份检查

- 文件：`/Users/macbock/Downloads/niuniu-workspace-2026-10-23.zip`，72,312,793 bytes。
- manifest v4，Zstd，1,132 个 payload 文件，解压总大小 184,556,953 bytes。
- 逐文件检查 manifest 中的大小和 SHA-256：全部通过。
- config / data / portable 文件数分别为 227 / 903 / 2。
- 两个配置为 Ws1、测试2；便携 Cookie 条目分别为 87、18，未发现空 value。未在报告中记录 Cookie 内容。
- 未发现被导出的 Singleton、LOCK 等运行锁文件。

完整性校验只能证明所列备份内容未损坏，不能独立证明所有网站登录态都可恢复。

## Mac 复现与对照

安装的启动器为 `/Applications/niuniu.app`，版本 2.1.12；内核 Chromium 版本 156.0.8078.48。

用户崩溃报告：`/Users/macbock/Library/Logs/DiagnosticReports/ShardX-2026-10-23-214200.ips`。退出的是内置 Chromium，主线程 CrBrowserMain，EXC_BREAKPOINT / SIGTRAP。

将 ZIP 中的数据提取到临时副本，使用两个配置分别测试空白 user-data 和备份 user-data。测试访问 about:blank，禁用后台网络及更新，并使用不可达的本地代理；未对网站账号进行在线登录验证。

| 内核 | 空白 Ws1 | 备份 Ws1 | 空白 测试2 | 备份 测试2 |
| --- | --- | --- | --- | --- |
| 当前品牌化内核 | exit -5 | exit -5 | exit -5 | exit -5 |
| 相同版本原始内核 | 启动正常 | 启动正常 | 启动正常 | 启动正常 |

“启动正常”指进程存活超过 10 秒且产生有效 DevToolsActivePort，随后由诊断脚本主动终止。品牌化内核复现的崩溃帧偏移与用户报告一致。不传指纹配置、使用普通窗口或改变路径别名，也会复现相同崩溃。

LLDB 定位到启动时读取的 `profile.last_used` 常量被清零，文件偏移为 `0xed4540e`。原始 framework 此处保留该常量。

## 品牌替换缺陷

位置：`src-tauri/src/brand_browser.rs` 的 `replace_welcome`。

该函数在整个二进制 section 中找第一个 `ShardX Browser`，向前找 DOCTYPE、向后找 closing html，然后将整个区间清零并写入短欢迎页。它没有检查这些标记是否属于同一个 NUL 结尾字符串，因而会跨越无关常量。

- Mac 原始 framework：选中 `0xed441d9..0xed480e7`，共 16,142 bytes、618 个 NUL，包含 `profile.last_used` 等启动常量。已安装 framework 对应位置已被覆盖，与欢迎页替换后的清零区域一致。
- Windows 原始 `ShardX-Windows/chrome.dll`：`.rdata` 中选中 `0x134ca920..0x134d3ed2`，共 38,322 bytes、4,951 个 NUL。第一个字符串仅 417 bytes，标题位于该字符串之外，覆盖区包含 PDF 模板等无关常量。Windows 调用点为 `src-tauri/src/brand_browser/pe.rs` 的 `patch_display_resources`。

原始内核仅下载到 `/private/tmp/niuniu-runtime-check-20261023` 用于对照，没有替换现有安装。诊断启动的浏览器进程均已终止。

## 已实施修复与验证

1. `replace_welcome` 现在只改写以 NUL 结尾、独立完整且含精确品牌标题的 HTML 字符串；不会跨越无关常量。新增短文档、缺失闭合、无关标题、多个字符串和尾部内容的回归测试。
2. Mac `niuniu-browser-brand-v5`、Windows `niuniu-browser-brand-v7-windows` 标记会使旧运行时失效。`runtime_install` 将重新下载并从 staging 原子安装干净内核，不会试图在已经清零的内核上打补丁。导入的账号数据不在 runtime 重装范围内。
3. 用原始 Chromium 156.0.8078.48 Mac app 副本完整执行品牌化和 ad-hoc 签名，再将该新品牌化内核用于 ZIP 中两个账号配置的空白/备份数据启动测试。四种组合均存活超过 10 秒并生成有效 `DevToolsActivePort`；诊断进程已退出。
4. 用同版本 Windows ZIP 内的真实 `chrome.dll` 执行 PE 品牌化并通过 Windows 资源验证逻辑。此项在 macOS 上验证二进制补丁与资源断言，未代替 Windows 实机启动测试。
5. Profile 选择状态现在会在启动加载和列表刷新时仅保留仍存在的 ID。单项删除立即清除其选择；批量删除仅清除成功删除项，失败项保留方便重试。增加选择状态单元测试。

本轮未在用户机器安装或重新打包 DMG/EXE；要让现有安装生效，需要用此代码构建并安装新版启动器。安装后旧品牌标记会促使客户端重提取内核。网站登录态未通过在线登录验证；备份数据副本只验证了浏览器启动。

当前原备份和账号数据应保留。此报告是检查结果，不代表已完成代码修复或重新打包。
