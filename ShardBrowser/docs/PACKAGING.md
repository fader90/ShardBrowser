# niuniu 打包文档

本文档说明 niuniu 的 macOS DMG、Windows EXE 和正式 Release 打包流程。

当前交付版本为桌面 **2.1.35**、插件 **1.7.93**。基于 `c99ef8d32c20615a28ac6e41a4bd7e7d450ea949`，桌面版本元数据由 2.1.34 升级至 2.1.35；构建输入与产物 SHA-256 见 [2.1.35 双端验证记录](../../artifacts/verification/rebuild-2.1.35-plugin-1.7.93/VERIFICATION.txt)。正式插件高于开发目录版本时，设置 `SHARDX_EXTENSION_SOURCE` 指向正式插件可加载目录。Windows x64 使用 Apple Silicon Mac 本地 Zig/MinGW 交叉编译，固定入口为 `npm run package:win`；macOS arm64 使用 `npm run package:dmg`。两端均按 package.json 版本命名并写入版本隔离目录。Windows 实机启动待验收；macOS 为 ad-hoc 签名，未公证。

## 2.1.35 插件 1.7.93

- 正式插件源为 `niuniu-extension-1.7.93.zip`，SHA-256：`a8edec07741be28a4edb1a6fc4ebcd7b01a6c67cb01cf82e45065c236b0ca2f0`。
- 本次 Windows x64 与 macOS arm64 使用 Mac 本地构建，独立输出至 `artifacts/archive/current/packages/desktop/{windows,macos}/2.1.35-plugin-1.7.93/`；2.1.35 作为正式版后，过期桌面包已从当前分发目录移入可恢复的系统废纸篓，清理清单与校验见 [清理记录](../../artifacts/verification/cleanup-2.1.35-20261119/VERIFICATION.txt)。
- Windows 构建耗时 83.4 秒，macOS DMG 耗时 88.92 秒。DMG 入口仅让 Tauri 生成 `.app`，再由固定 `hdiutil` 步骤生成正式镜像，避免重复制作 Tauri 临时 DMG。
- 配置传输测试 11/11 通过；提醒测试 31 项通过、0 失败、1 项 Windows 可选集成测试跳过。插件嵌入、checksum、架构、DMG 挂载验证结果见 [完整验证记录](../../artifacts/verification/rebuild-2.1.35-plugin-1.7.93/VERIFICATION.txt)。

## 2.1.34 插件 1.7.92

- 正式插件源为 `niuniu-extension-1.7.92.zip`，SHA-256：`33d988b12a62e9062843978d36ad3b70c525746e0a737832899c741794eb4924`；双端 provenance 的源码、前端、插件文件哈希一致。
- Windows x64：本机交叉构建 83.08 秒；macOS arm64 DMG：126.54 秒。构建产物曾写入 `artifacts/archive/current/packages/desktop/{windows,macos}/2.1.34-plugin-1.7.92/`，后随 2.1.35 正式化移入可恢复的系统废纸篓；原构建和校验记录仍在 [验证归档](../../artifacts/verification/rebuild-2.1.34-plugin-1.7.92/VERIFICATION.txt)。
- 配置传输测试 11/11 通过；提醒测试 31 项通过、0 失败、1 项 Windows 可选集成测试跳过。ZIP CRC/内外 SHA、PE x64、DMG checksum、只读挂载版本/arm64、插件字节及 codesign 校验通过。
- Windows 实机启动待验收；macOS ad-hoc 签名，未公证。

## 2.1.33 插件 1.7.89 / 提醒组件 1.2.0

- 纳入最新 Windows 退出流程、子进程回收及提醒修复；本地 HEAD 与 origin/main 一致，提交 `837537a2169d6655d0d867b0234c694610108bef`，包含现有未提交修改。
- 固定入口 `npm run package:win` 耗时 81.8 秒；双端复用已验证本地引擎，DMG 构建耗时 119.35 秒。Cargo 缓存保留，无 GitHub Actions。
- 通知测试 32 项、配置导入导出测试 11 项、Rust 进程退出、通知和插件回归测试全部通过。双端源码、前端、助手插件哈希一致，助手及提醒组件全部资源字节已验证内嵌。
- 当时的 EXE、便携 ZIP 与 DMG 已移入可恢复的系统废纸篓；[构建核验记录](../../artifacts/archive/current/docs/rebuild-2.1.33-plugin-1.7.89-20261111/VERIFICATION.txt)仍保留。

## 2.1.32 插件 1.7.89 / 提醒组件 1.2.0

- 纳入最新 Windows 提醒图标与自检改动；本地 HEAD 与 origin/main 一致，提交 `837537a2169d6655d0d867b0234c694610108bef`，包含现有未提交修改。
- 固定入口 `npm run package:win` 耗时 106.54 秒；DMG 在首次代理引擎下载连接重置后，使用现有已验证的同版本 macOS 引擎完成，成功构建耗时 120.85 秒。Cargo 缓存保留，无 GitHub Actions。
- 通知测试 30 项、配置导入导出测试 11 项、Rust 通知和插件测试 5 项全部通过。双端源码、前端、助手插件哈希一致，助手及提醒组件全部资源字节已验证内嵌。
- [EXE](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.32-windows-x64.exe)、[便携 ZIP](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.32-windows-x64.zip)、[DMG](../../artifacts/archive/current/packages/desktop/macos/niuniu_2.1.32_aarch64.dmg)；[验证与清理记录](../../artifacts/archive/current/docs/rebuild-2.1.32-plugin-1.7.89-20261111/VERIFICATION.txt)。

## 2.1.31 插件 1.7.89 / 提醒组件 1.2.0

- 基于最新远端 main 提交 `837537a2169d6655d0d867b0234c694610108bef` 和现有工作区改动，纳入新的 Windows 浏览器提醒修复。
- 在 Mac 本地执行 `npm run package:win`（114.23 秒）、`npm run package:dmg`（158.24 秒），保留 Cargo 缓存，未使用 GitHub Actions。
- 通知测试 29 项（含 Windows 宿主交叉编译）、配置导入导出测试 11 项、Rust 通知/插件回归 5 项通过。
- 双端 provenance 的源码、前端及助手插件哈希一致；二进制内助手插件 1.7.89 和提醒组件 1.2.0 的全部文件字节匹配。
- [EXE](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.31-windows-x64.exe)、[便携 ZIP](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.31-windows-x64.zip)、[DMG](../../artifacts/archive/current/packages/desktop/macos/niuniu_2.1.31_aarch64.dmg)；[完整验证记录](../../artifacts/archive/current/docs/rebuild-2.1.31-plugin-1.7.89-20261111/VERIFICATION.txt)。

## 2.1.30 插件 1.7.89

- 当前远端 main 与本地 HEAD 一致，纳入工作树中最新的浏览器提醒、启动和图标修改；保留原有未提交工作。
- 正式插件 1.7.89 ZIP 与目录逐文件一致；双端 provenance 的源码、前端和内嵌插件哈希相同，18 个插件文件字节已核对在两端二进制中。
- 本机固定入口 `npm run package:win` 耗时 81.58 秒；`npm run package:dmg` 耗时 111.91 秒，合计 193.49 秒（不含前后测试和校验）。
- 当前 [EXE](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.30-windows-x64.exe)、[便携 ZIP](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.30-windows-x64.zip)、[DMG](../../artifacts/archive/current/packages/desktop/macos/niuniu_2.1.30_aarch64.dmg)；[验证记录](../../artifacts/archive/current/docs/rebuild-2.1.30-plugin-1.7.89-20261110/VERIFICATION.txt)。

## 2.1.29 插件 1.7.89

- 使用正式插件 ZIP `niuniu-extension-1.7.89.zip`（SHA-256 `ea759b5fc10e8885509cd66fd625aefd3028d1f8bcbc8f945c2450a23359bab2`），构建前显式设置 `SHARDX_EXTENSION_SOURCE`。
- Windows x64：[EXE](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.29-windows-x64.exe)、[便携 ZIP](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.29-windows-x64.zip)；macOS arm64：[DMG](../../artifacts/archive/current/packages/desktop/macos/niuniu_2.1.29_aarch64.dmg)。
- Windows 与 macOS provenance 均记录桌面 `2.1.29`、插件 `1.7.89`。Windows ZIP CRC、SHA 清单及 PE x64 架构校验通过；DMG 校验、arm64 应用、内嵌插件版本及签名校验通过。
- [完整构建与验证记录](../../artifacts/archive/current/docs/rebuild-2.1.29-plugin-1.7.89-20261110/VERIFICATION.txt)。

## 2.1.28 插件 1.7.89

- 正式插件源为 `niuniu-extension-1.7.89.zip`，SHA-256：`ea759b5fc10e8885509cd66fd625aefd3028d1f8bcbc8f945c2450a23359bab2`。
- Windows x64 本地包：[EXE](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.28-windows-x64.exe)；[便携 ZIP](../../artifacts/archive/current/packages/desktop/windows/niuniu-2.1.28-windows-x64.zip)。
- macOS arm64 安装镜像：[DMG](../../artifacts/archive/current/packages/desktop/macos/niuniu_2.1.28_aarch64.dmg)。
- Windows provenance 记录桌面 `2.1.28`、插件 `1.7.89`；[macOS provenance](../../artifacts/archive/current/packages/desktop/macos/BUILD-PROVENANCE-2.1.28.json)记录同一版本和 arm64 目标。ZIP CRC、SHA 清单与 PE x64 架构校验通过；DMG 镜像校验、只读挂载、应用版本、arm64 架构、内嵌插件清单和 ad-hoc 签名校验通过。
- 双端产物 SHA-256 和执行结果见[验证记录](../../artifacts/archive/current/docs/rebuild-2.1.28-plugin-1.7.89-20261110/VERIFICATION.txt)。

## 2.1.27 插件 1.7.89

- 提醒组件升级至 1.1.1：启动器退出或重启后显示服务断线与恢复步骤，原生模块状态单独显示，失败的模拟标记为未送达。
- 图标提醒依赖 niuniu 主程序运行；重启启动器后，关闭旧配置浏览器窗口，再从 niuniu 启动此配置。
- Mac 隔离浏览器真实端到端验证涵盖 3/4/0 原生回执、401 令牌失效、恢复连接和本地服务停止。
- [本次双端核验](../../artifacts/archive/current/docs/rebuild-2.1.27-plugin-1.7.89-20261110/VERIFICATION.txt)。

## 2.1.26 插件 1.7.89

- 本次重建包含新的浏览器图标、独立配置未读提醒，以及 Zig 原生提醒模块编译修复。GCC 保留 `-static-libgcc`；Zig/Clang 不传此 GCC 专属参数，保留 `-Werror`。
- 双端构建依次执行，共用内嵌插件和代理引擎目录。插件从正式 ZIP 校验、解压并作为显式输入；开始前备份资源，结束后恢复并比对哈希。增量 Cargo 缓存保持不清理。
- 2026-11-10 本次成功构建耗时：Windows 78 秒，DMG 129 秒，不包含前后测试及首次失败诊断耗时。
- [完整验证与回退记录](../../artifacts/archive/current/docs/rebuild-2.1.26-plugin-1.7.89-20261110/VERIFICATION.txt)。

在 ShardBrowser 目录执行：

```sh
export SHARDX_EXTENSION_SOURCE=../artifacts/archive/current/packages/extension/niuniu-extension
npm run package:win
npm run package:dmg
```

构建前核对正式 ZIP、可加载目录、manifest 及运行脚本版本/哈希；显式输入不应依赖版本落后的开发目录。归档入口只在包内容、版本、来源和 SHA-256 验证通过后更新。

## 2.1.24 插件 1.7.89

- 从最新 `origin/main` 提交 `e27128e7a33c8ae93069f99d3330ae46e7f9269c` 构建桌面 2.1.24。
- 打包使用正式插件 ZIP `niuniu-extension-1.7.89.zip`（SHA-256 `ea759b5fc10e8885509cd66fd625aefd3028d1f8bcbc8f945c2450a23359bab2`），命令前设置 `SHARDX_EXTENSION_SOURCE=../artifacts/archive/current/packages/extension/niuniu-extension`，避免默认本地开发目录中的 1.7.79 被打入包。
- Windows EXE 与 macOS DMG provenance 均记录插件 1.7.89；DMG 只读挂载、代码签名及镜像校验通过，Windows 包 CRC、PE 架构与内部 SHA-256 清单通过。
- 完整构建日志、输出校验值和环境状态见当前归档的 [重建验证记录](../../artifacts/archive/current/docs/rebuild-2.1.24-plugin-1.7.89-20261108/VERIFICATION.txt)。

## 2.1.23 插件 1.7.69

- 浏览器扩展将当前配置的 WhatsApp 未读数量经配置专属令牌发送至本机回环服务；桌面端在任务栏或 Dock 显示该浏览器配置的数字徽标和新消息提醒。
- 客户搜索索引跟踪原生会话行和账号状态，搜索随虚拟会话列表加载与变化更新。
- Mac 本地构建双端包；发布前校验两个 provenance、独立插件包和嵌入资源哈希。

## 2.1.22 插件 1.7.68

- 客户搜索合并已保存的客户资料、当前账号 WhatsApp 会话目录和原生会话行；按稳定会话 JID 校验账号与目标，支持定位未保存为客户资料的会话，并把选中行滚动至列表中央。
- 更新日志加入系统侧栏固定入口；已有工作区首次升级时补显示更新提示，新工作区不展示无关提示。
- Mac 本地构建双端包，发布前逐文件核对独立插件源、桌面内嵌插件与 DMG/EXE provenance。

## 2.1.21 插件 1.7.67

- 复用有界历史解析缓存和已挂载翻译结果，减少切换会话、语音控件、客户同步及聊天导出的重复 DOM 更新和存储写入。
- 双端继续使用 Mac 本地打包；发布前核对源文件、内置插件、独立插件包和两端 provenance 的逐文件哈希。

## 2.1.20 插件 1.7.66

- 内置插件升级至 1.7.66，新增独立客户资料搜索，支持模糊/精准匹配、手机号尾号与键盘定位。
- 发布前核对本地插件、内嵌插件、独立插件包和两端 provenance 的版本与逐文件哈希一致。

## 2.1.19 插件 1.7.65

- 新版本补丁日志会在 Windows 任务栏图标显示红色数字并闪烁，在 macOS Dock 图标显示未读数字并弹跳提醒；离开补丁日志后清除徽标。

## 2.1.18 插件 1.7.65

- 更新代理位置不可用时的提示，明确自动时区回退为 `Asia/Shanghai`、不会使用本机时区，并提示重测代理或手动设置时区。

## 2.1.17 插件 1.7.65

- SOCKS5 UDP 检查和自动时区/语言/地理位置查询并行执行，减少启动前串行网络等待。
- 启动专用 Geo、UDP、直发 UDP 检查分别限制在 5 秒、5 秒和 2 秒内，超时沿用既有缓存或隐私回退。
- WebRTC 复用自动定位得到的出口 IP，自动定位已经失败时不重复查询；`block`、无代理直连和已验证 UDP 中继模式跳过无用请求。
- 启动日志记录授权、配置、代理、网络检查、浏览器准备和进程创建各阶段耗时，便于区分启动器等待与浏览器内核启动时间。

## 2.1.16 插件 1.7.65

- 升级桌面内置浏览器插件至 1.7.65，覆盖翻译缓存恢复与布局/滚动锚点、语音消息来源绑定及默认值回归。
- 插件运行时文件由本地源目录同步至 Tauri 内嵌目录；本地插件 Node 测试和桌面配置传输测试须通过后构建。
- macOS DMG 在 Apple Silicon 本机打包；Windows x64 可由 Windows Actions/MSVC runner 构建，或按下方流程在 Apple Silicon Mac 上交叉编译 GNU ABI。两个包的 provenance 均记录插件版本和源码提交。

## 2.1.15 插件 1.7.54

- 将桌面内置浏览器插件升至 1.7.54，包含翻译缓存即时恢复、会话级并发隔离、消息区快捷滚动和客户资料状态显示调整。
- macOS Apple Silicon DMG 与 Windows x64 便携 EXE 均从相同源码提交构建。插件在 `prebuild` 阶段从 `../shardx-web-assistant-local/` 同步；提交前核对其 manifest、后台和内容脚本版本一致。
- 插件回归包括 Node 测试与 Chrome 浏览器测试；双端包仍按各平台 native runner 构建和校验。

## 2.1.14 Windows 内核安装修复

兼容当前上游内核起始页的 `ShardBrowser` 标题及原有 `ShardX Browser` 标题，修复下载完成后欢迎页校验失败、回滚并反复下载的问题。保留同一 NUL 字符串范围限制、Windows 校验和更新失败回滚，不修改账号数据。真实 CDN 内核的修复前后对照与发布验收步骤见 [Windows 内核安装回归](WINDOWS-RUNTIME-REBRAND-20261025.md)。

## 2.1.13 配置 ZIP 范围修复

- 默认“导出所选 ZIP（数量）”仅导出点击时勾选的配置、浏览器持久资料、Cookie 及实际绑定的代理/扩展/指纹；空选禁止，未勾选的运行配置不停止、不导出。缓存、其他账号、回收站、全局设置和授权不进入配置 ZIP。
- 默认“导入配置 ZIP”合并导入，保留其他配置和目标全局设置。相同配置 ID 必须明确确认覆盖；原数据保留独立备份，依赖 ID 冲突重新映射，避免修改其他账号的绑定。
- “完整备份工具”是独立入口。完整恢复需要单独确认，会替换整个工作区；覆盖前数据保留在返回的备份目录。普通导入也支持 v1–v4 旧整包，但仅取账号与其依赖。旧整包包含的账号范围不会因当前勾选而缩小，请核对预览清单。
- 新配置包为 v5（ZIP/Zstd），仅供 **2.1.13 及以后支持 v5 的版本** 导入；2.1.12 及更早版本不能读取。完整工作区备份仍为 v4。Windows 与 Mac 迁移需兼容浏览器内核，部分网站可能要求重新验证，系统密钥和跨系统保存的密码不能保证迁移。
- `npm run test:profile-transfer` 执行前端选择/对话框/IPC 回归；`prebuild` 自动运行，因此本地 DMG 与 Windows 快速打包均不能跳过这项检查。Rust 全量回归覆盖隔离临时目录中的真实 ZIP、SQLite Cookie、合并和回滚。

详细验收记录见 [配置 ZIP 修复说明](PROFILE-ZIP-FIX-20261025.md)。

## 2.1.1 授权与桌面流程修复

2.1.1 修复启动授权同步顺序、同一配置并发启动、失效绑定代理静默直连、运行中数据删除、IPv6 代理检测、HTTPS 代理探测及大签名授权响应被 32 KiB 限额误拒等问题。两平台共用提交 `2f7be3cb31646a660d8261549d9dd5573633b9a6`，内置插件均为 1.7.26。Windows 原生 CI 运行完整 Rust 回归后才发布 EXE；修复验证记录见 `artifacts/archive/current/docs/DESKTOP-FLOW-AUDIT-2.1.1.md`。

客户端更新保留现有浏览器数据。已运行浏览器需退出并重新启动，才能应用新版启动和代理逻辑。macOS DMG 为 ad-hoc 签名，未进行 Apple 公证。Windows EXE 未进行 Authenticode 签名。

## 分支用途

| 分支 | 用途 | 状态 |
| --- | --- | --- |
| `main` | GitHub 默认主线与当前产品源码 | niuniu 2.1.23 / 插件 1.7.69；日常开发、测试及发布来源 |
| `codex/package-niuniu-2.0.4-1724` | Windows workflow 与长期 Cargo 缓存 | 固定打包基础设施分支；手动触发时传入产品分支和 SHA |

整理前的九个旧分支 tip 已分别归档为 `archive/2026-10-22/<原分支名>` 标签，并保存在仓库外 Git bundle；不需要用多个活动分支维持历史。

## 2.1.2 桌面流程与品牌修复

Windows 浏览器运行时同时清除任务栏窗口菜单中的裸 `ShardX` 名称和带配置名称的标题；品牌标记升级后，旧运行时会重新提取再打标。工作区导入/导出和数据目录迁移会阻止并发启动及另一轮工作区操作。网络路由后台检查改为每 5 秒一次；旧授权服务缺少快速检查接口时，启动时回退到标准续验，后台探测降为每分钟一次。

本版完整审计与校验结果见 `artifacts/archive/current/docs/DESKTOP-FLOW-AUDIT-2.1.2.md`。Windows EXE 使用原生 Windows Actions 构建；本机 macOS 只能验证其 PE 格式、校验值和来源清单，不能替代 Windows 实机验收。

## 2.0.5 授权版

所有 DMG / EXE 共用 `src-tauri/license-config.json` 中的 Ed25519 公钥，不包含私钥。
默认授权地址为 `https://dmg.88honpay.com`，设置页隐藏服务地址，状态灯旁仅显示 `dmg` 作为服务标识。激活和续验使用构建时配置及已保存的授权地址。旧安装保存的 `http://127.0.0.1:8790` 会迁移到新默认地址，其他自定义授权地址保留。
配套 Docker 服务、密钥部署及授权规则见 [`services/license-server/README.md`](../services/license-server/README.md)。
构建和授权测试需 Node.js 24。运行 `node --test services/license-server/tests/*.test.mjs`、
`cargo test --manifest-path src-tauri/Cargo.toml --lib licensing::tests`、`npm run check:i18n`、`npm run build`。
授权规则不得用构建参数关闭；调试版也执行同一启动检查。
部署 ZIP 通过 `python3 scripts/package-license.py` 生成到正式归档 `artifacts/archive/current/packages/services/license-server/`，不包含 `.env`、数据库或签名私钥。插件和 AI Docker 包也写入同一正式归档，ZIP 文件名使用各自的最新版本号。桌面 DMG/EXE 也使用 current 下的固定分类目录，产品版本仅写入文件名。
需要指定交付位置时，可传入 `--output-dir /绝对路径/已有归档/packages/services/license-server`。默认使用固定正式归档 `artifacts/archive/current/`，不因桌面版本号变化额外创建服务归档目录。

## 1. 打包前检查

所有命令默认在仓库目录执行：

```bash
cd /Users/macbock/Downloads/ShardX/ShardBrowser
```

确认当前代码已经提交，并确认插件源码存在：

```bash
git status --short
git log -1 --oneline
test -f ../shardx-web-assistant-local/manifest.json
```

浏览器插件会在前端构建的 `prebuild` 阶段同步到
`src-tauri/browser-extension/shardx-web-assistant`。同步时会读取插件
`manifest.json` 的版本号，并复制运行时文件。

如果使用 Windows 打包脚本，当前分支必须已经推送到 `origin`，且远程分支
必须包含本地 `HEAD`：

```bash
git branch --show-current
git push origin "$(git branch --show-current)"
```

## 2. Windows x64 便携 EXE

Apple Silicon Mac 上固定使用本地 Zig + MinGW 交叉编译，不触发 GitHub Actions。进入
`ShardBrowser/` 后运行：

```bash
npm run package:win
```

该入口与 `npm run package:win:mac` 相同，会编译 `x86_64-pc-windows-gnu`，打入 x64
`WebView2Loader.dll`，生成 SHA-256、provenance 和 ZIP CRC，并输出版本化文件名。GitHub Actions
流程仍可通过 `npm run package:win:github` 显式调用，但不作为默认构建方式。

后续重复构建会复用 `src-tauri/target/x86_64-pc-windows-gnu` Cargo 增量缓存；依赖或 Rust 源码
变化时只重编受影响的单元。避免运行 `cargo clean`。首次构建仍需准备 Zig、NASM、MinGW 和 Rust
target；可在终端分别检查 `zig`、`nasm`、`x86_64-w64-mingw32-windres`、`cargo zigbuild`。

只有显式调用 `package:win:github` 时才需要 GitHub CLI、远程分支和 Actions 缓存分支。Mac 本地默认
流程不依赖远程提交或 Actions 存储。

### 环境要求

GitHub Actions 备用流程才需要：

```text
git, gh, curl, unzip, zip, python3, shasum, tr
```

并且 `gh` 已登录有仓库访问权限：

```bash
gh auth status
```

### Windows 本机打包（不使用 GitHub Actions）

GitHub Actions 不是构建 Windows EXE 的必需条件。若不希望使用 Actions，直接在
Windows x64 主机运行本地构建即可；本仓库使用 MSVC ABI，因此 macOS 本机不执行这条
原生构建命令。Windows 主机需安装 Node.js 24、Rust stable、Rust target
`x86_64-pc-windows-msvc` 和 Visual Studio 2022 Build Tools 的 C++ workload。
本地构建只使用 Windows 主机的 CPU、磁盘和网络，不会触发 GitHub runner 或产生 Actions 费用。

在 Windows PowerShell 中进入 `ShardBrowser` 目录并运行：

```powershell
npm run package:win:local
```

该命令安装锁定的 npm 依赖，运行既有 Tauri `prebuild` 检查与插件同步，编译 MSVC x64 EXE，
从 Visual Studio 安装目录复制 VC 运行库，生成 provenance、SHA-256 清单和便携 ZIP，最后核对
ZIP 必需文件。产物默认写入 `../artifacts/archive/current/packages/desktop/windows/`；
可通过 `SHARDX_WINDOWS_OUTPUT_DIR` 指向其他目录。首次构建需要下载依赖并完整编译，后续构建
会复用本机 `src-tauri/target/` 增量缓存；`cargo clean` 会删除该缓存并使下次构建变慢。

脚本 `scripts/package-windows-macos.sh` 会：

1. 按本机 `package.json` 版本构建 Windows x64 GNU EXE。
2. 从构建目录复制 EXE 和 x64 `WebView2Loader.dll`。
3. 校验 PE 架构，生成 provenance 和 SHA-256 清单。
4. 生成 ZIP、检查 CRC 和文件哈希，再发布到本机归档目录。

默认输出目录是分类归档中的 `artifacts/archive/current/packages/desktop/windows/`：

```text
/Users/macbock/Downloads/ShardX/artifacts/archive/current/packages/desktop/windows/niuniu-<版本>-windows-x64.exe
/Users/macbock/Downloads/ShardX/artifacts/archive/current/packages/desktop/windows/niuniu-<版本>-windows-x64.zip
/Users/macbock/Downloads/ShardX/artifacts/archive/current/packages/desktop/windows/niuniu-<版本>-windows-x64.zip.sha256
```

Windows 请解压并在同一目录中运行 EXE；不要只复制单独的 EXE 文件。`WebView2Loader.dll` 必须与
EXE 放在同一目录。Mac GNU 包使用 MinGW target；Windows 原生 MSVC 包由 Windows PowerShell 本地
入口生成，随包包含其 VC app-local 运行库。

可以临时指定其他输出目录：

```bash
SHARDX_WINDOWS_OUTPUT_DIR=/tmp/shardx-win npm run package:win
```

当前提交已经有成功构建、但需要重新编译时：

```bash
SHARDX_FORCE_BUILD=1 npm run package:win
```

GitHub 备用流程可通过 `npm run package:win:github` 调用；需要等 Actions 全部检查通过后再发布文件时执行：

```bash
SHARDX_WAIT_FOR_CHECKS=1 npm run package:win:github
```

固定缓存分支的并发构建会排队，避免互相取消。默认缓存分支可用
`SHARDX_CACHE_BRANCH` 覆盖。

也可以直接手动触发同一流程：

```bash
gh workflow run windows-test-build.yml \
  --repo fader90/ShardX \
  --ref codex/package-niuniu-2.0.4-1724 \
  -f source_branch="$(git branch --show-current)" \
  -f source_sha="$(git rev-parse HEAD)"
```

`--ref` 决定 Cargo cache scope；`source_branch` 决定 runner 从哪里 checkout，`source_sha` 必须与
该分支当前 HEAD 完全相同。两者都必须已推送，否则打包会在 checkout/校验阶段失败。

### Windows EXE 本地验收

首次启动会单独下载 CDN 浏览器内核。EXE 编译成功不代表当前上游内核的品牌处理一定成功；修改品牌处理或上游内核更新时，还需按 [Windows 内核安装回归](WINDOWS-RUNTIME-REBRAND-20261025.md) 对当前 CDN 的真实 `chrome.dll` 临时副本执行资源补丁与校验。不能跳过校验，也不能将测试副本指向用户正在使用的内核。

在 macOS 上只能检查 PE 格式和校验值，不能替代 Windows 实机运行测试：

```bash
cd /Users/macbock/Downloads/ShardX
unzip -l artifacts/archive/current/packages/desktop/windows/niuniu-<版本>-windows-x64.zip
(cd artifacts/archive/current/packages/desktop/windows && shasum -a 256 -c SHA256SUMS.txt)
```

正确结果应包含：

```text
PE32+ executable (GUI) x86-64, for MS Windows
...: OK
```

ZIP 内容还应包含 `msvcp140.dll`、`vcruntime140.dll` 与 x64 `WebView2Loader.dll`；构建脚本会检查文件存在、
SHA-256 与 loader 的 PE 架构，避免缺失 DLL 导致 Windows 启动失败。

Windows 实机还应打开 EXE，创建或导入一个 workspace，启动浏览器，并确认
插件功能可用。便携 EXE 会把内置插件资源随程序带上，首次启动时释放到应用数据目录。

## 3. 正式 Release（同时生成 DMG 和 Windows 安装包）

正式发布使用 `.github/workflows/release.yml`。它在平台原生 runner 上构建：

| 平台 | 产物 |
| --- | --- |
| macOS Apple Silicon | `.dmg`、`.app.tar.gz` |
| Windows x64 | `.msi`、便携 `.exe` |
| Linux x64 | `.AppImage`、`.deb` |

### 通过 Git tag 发布

在确认代码已经合并到要发布的分支后执行：

```bash
cd /Users/macbock/Downloads/ShardX/ShardBrowser
git status --short
git tag v2.0.5
git push origin v2.0.5
```

`v*` tag 会自动触发 Release workflow。完成后，在 GitHub Releases 页面下载
对应的 DMG、MSI 或便携 EXE。

版本号应与 `package.json`、`src-tauri/tauri.conf.json` 中的应用版本保持一致。
发布新版本时，先修改版本号并提交，再创建对应 tag。

### 手动运行 Release workflow

也可以在 GitHub Actions 页面选择 `Release`，点击 `Run workflow`，填写 tag，
例如 `v2.0.5`。手动运行不会替代版本检查，tag 仍应指向正确的提交。

### 签名和公证

Release workflow 会检查以下 GitHub Actions secrets：

```text
APPLE_CERTIFICATE
APPLE_CERTIFICATE_PASSWORD
APPLE_SIGNING_IDENTITY
APPLE_API_KEY
APPLE_API_ISSUER
APPLE_API_KEY_P8
```

全部存在时，macOS DMG 会签名并提交 Apple notarization，成功后 stapling 并验证。
缺少任意一个时，workflow 仍会生成未签名 DMG。当前仓库没有 Authenticode
证书，因此 Windows EXE/MSI 可能显示 SmartScreen 警告。

## 4. macOS 本机手动生成 DMG

仅在 Apple Silicon macOS 上执行。它适合本机快速检查 DMG，不会创建 GitHub Release。

### 环境要求

需要安装 Node.js 24、Rust stable、Xcode Command Line Tools，并在仓库根目录执行：

```bash
xcode-select --install
node --version
rustc --version
```

本机 Homebrew Node 如果因缺失 `libsimdjson` 无法启动，使用可用的独立 Node，不要通过跳过授权服务测试绕过。此工作站已验证可用：

```bash
export PATH=/Users/macbock/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:/Users/macbock/.nvm/versions/node/v20.19.5/bin:$PATH
node --version
node -e 'require("node:sqlite")'
npm run test:profile-transfer
npm run check:i18n
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

上述 Node 24 支持全量 Rust 测试启动的授权服务。Node 20 可用于前端/打包，但不能运行依赖 `node:sqlite` 的授权回归。不要为打包修改系统 Node 或全局动态库。

### 执行

```bash
cd /Users/macbock/Downloads/ShardX/ShardBrowser
npm ci
npm run package:dmg
```

DMG 将以正确版本名输出到 `../artifacts/archive/current/packages/desktop/macos/`：

```text
niuniu_<package.json版本>_aarch64.dmg
```

未签名或未公证的 DMG 首次打开时可能被 Gatekeeper 拦截。确认来源后，可执行：

```bash
xattr -dr com.apple.quarantine "/Applications/niuniu.app"
```

`package:dmg` 会完成 app 构建、DMG 生成、`hdiutil verify` 和 SHA-256 sidecar 写入。
### 本机 DMG 校验

```bash
dmg="$(find src-tauri/target/aarch64-apple-darwin/release/bundle/dmg -name '*.dmg' -print -quit)"
test -n "$dmg"
hdiutil verify "$dmg"
shasum -a 256 "$dmg" > "$dmg.sha256"
```

如果 `.app` 已成功生成，但 Tauri 的 `bundle_dmg.sh` 在 Finder 外观/卸载阶段失败，可先把唯一目标 `.app` 复制到隔离 staging 目录，再生成标准 DMG。该方式不依赖 Finder AppleScript；映像根目录包含 `niuniu.app`，用户可将其拖入“应用程序”。

```bash
cd /Users/macbock/Downloads/ShardX/ShardBrowser
version="$(node -p 'require("./package.json").version')"
macos_dir="../artifacts/archive/current/packages/desktop/macos"
dmg="$macos_dir/niuniu_${version}_aarch64.dmg"
stage="$(mktemp -d /tmp/niuniu-dmg-stage.XXXXXX)"
ditto "src-tauri/target/aarch64-apple-darwin/release/bundle/macos/niuniu.app" "$stage/niuniu.app"
hdiutil create -srcfolder "$stage" \
  -volname "niuniu $version" \
  -fs HFS+ -format UDZO -imagekey zlib-level=9 -ov "$dmg"
hdiutil verify "$dmg"
(cd "$macos_dir" && shasum -a 256 "$(basename "$dmg")" > "$(basename "$dmg").sha256")
node -e 'require("node:fs").rmSync(process.argv[1], { recursive: true, force: true })' "$stage"
```

不要直接把 `bundle/macos/` 作为 DMG 源目录，因为失败的 Tauri bundler 可能留下 `rw.*.dmg` 中间映像。

## 5. 构建缓存和耗时

Mac 本地 Windows 交叉构建使用 Cargo registry 和
`src-tauri/target/x86_64-pc-windows-gnu` 增量缓存。第一次构建通常较慢；后续相同依赖的构建会明显缩短。
测试通过 `NIUNIU_TEST_MANIFEST=1` 触发 build.rs 重跑，因此 target 缓存必须在测试前保存；
不应把测试后的 target 当作普通 EXE 构建缓存。

每次修改 Rust 依赖、`Cargo.lock`、Tauri 配置或内置插件资源后，仍可能触发较长的
链接或重新编译。EXE 下载通常只需要几秒到几十秒，不是主要耗时来源。

## 6. GitHub Actions 存储配额

GitHub Free 私有仓库当前包含 500 MB Actions artifact/Packages 存储和每仓库 10 GB Actions
cache 存储；两类额度独立计算。不要把每次 Windows 测试包长期留在 Actions artifacts 中。

- Windows 测试 EXE artifact 保留 3 天，需在测试窗口内下载；正式留存的交付包放入本地归档。
- 仅显式调用 GitHub 备用流程时，Windows 构建才在固定分支 `codex/package-niuniu-2.0.4-1724` 运行；默认本地流程不写入 Actions 缓存。
- Cargo 缓存保留当前可复用的最新 `win-x64-cargo-v3-*` 快照；npm 只保留最新依赖锁文件缓存。
- 每月或缓存用量超过 7 GB 时检查 Actions > Caches，删除非固定打包分支缓存、旧版 `win-x64-cargo-v2-*`
  和不再命中的旧锁文件快照。不要为减少占用清空当前热 Cargo target 缓存。
- 变更依赖锁文件会产生新的按锁文件哈希命名的快照；GitHub 按最近访问顺序淘汰超出仓库缓存上限的内容，
  但应主动审计，避免超过免费额度或失去热缓存后增加构建时间。

2026-10-27 清理前 Actions cache 为 687 项、10,485,289,988 字节；artifacts 为 37 项、
1,363,454,315 字节。清理后缓存明细为 3 项、1,460,071,380 字节（最新 Cargo、npm 和 sccache
标记），artifact 为 1 项、50,518,106 字节（最新成功 Windows 2.1.15 包）；旧分支缓存及旧测试包已删除。
Cache usage 汇总接口仍短暂返回旧统计值，缓存明细接口已确认只剩这 3 项。仓库 Git 本体约 71 MB，
无 Git LFS 文件、GitHub Packages 或 Release assets。

## 7. 产物清理

`artifacts/` 只放本地下载结果。确认新文件校验通过后，可以删除旧归档、中间 ZIP、
`.DS_Store` 和空目录；保留当前 EXE、`SHA256SUMS.txt` 以及需要留存的最新 DMG。

不要删除源码目录、`src-tauri/target` 或用户 workspace 数据目录。

## 8. 常见错误

### 远程分支未包含当前提交

错误信息表示本地提交没有推送。执行：

```bash
git push origin "$(git branch --show-current)"
```

### `gh` 未登录或没有权限

```bash
gh auth login
gh auth status
```

### Windows 构建运行失败

先打开脚本输出的 Actions URL，查看失败步骤。不要连续重复触发；先确认是
依赖安装、Rust 编译、资源嵌入还是 artifact 上传失败。

### macOS 找不到 DMG

检查目标目录：

```bash
find src-tauri/target -path '*/bundle/dmg/*.dmg' -print
```

构建使用 `--no-bundle` 时不会生成 DMG；需要 DMG 必须运行完整的
`npx tauri build --target aarch64-apple-darwin`。

## 历史：2.0.6 前置代理同步修复

浏览器每次启动前主动同步授权端网络出口，不再等待 15 分钟定时续验。批量并发启动复用进行中的同步。联网失败保留离线授权与最近一次验证的网络配置，并显示提示；已验证的网络配置损坏时拒绝启动，避免静默转为本机直连。

“直连”表示未绑定配置级代理：全局出口启用后，实际链路为浏览器 → 前置代理 → 目标网站。已运行的浏览器需停止后重新启动才切换出口。运行列表依据进程启动时的真实路由显示“前置代理出口”，设置页显示已同步的代理启用状态与数量，不展示凭据。

本次修复包沿用现有归档目录：`artifacts/archive/current/packages/desktop/macos/niuniu-2.0.6-macos-arm64.dmg`。旧版本保留。授权服务 1.2.8 沿用 `current/packages/services/license-server/`；该服务更新补充启动同步日志 `trigger: launch` 及生效提示。客户端修复与现有 1.2.7 服务兼容。

## 交付归档整理规则（2026-10-19）

统一交付入口固定为 `artifacts/archive/current/`，历史平行目录已移至 `.artifacts-archive/`。桌面 DMG/EXE 保持在 `packages/desktop/macos/` 和 `packages/desktop/windows/` 分类目录；不按版本额外创建目录。当前桌面源码为 2.1.2，内置插件为 1.7.27。流程审计及构建校验见 `artifacts/archive/current/docs/`。

## 2.1.1 流程与逻辑修复

启动时先同步授权，避免合法续期后仍被旧本地过期状态拦截；同一配置启动使用互斥预留，避免并发启动争用用户数据；绑定代理缺失或本地代理文件损坏时停止启动，不转为直连；运行/准备中的配置不可删除，文件夹归档失败不会继续永久删除；修复 IPv6 代理和 TLS HTTPS 代理检测；签名授权响应上限覆盖合法最大证书及封装。完整回归记录见 `artifacts/archive/current/docs/DESKTOP-FLOW-AUDIT-2.1.1.md`。

## 代理引擎（2.1.0 起）

`prebuild` 自动运行 `scripts/prepare-proxy-engine.mjs`，校验并准备固定版本 sing-box 1.14.3。Mac ARM64、Windows x64、Linux x64 构建使用各平台原生引擎，EXE 内嵌运行文件；DMG 的 app 也包含 `resources/sing-box` 和 COPYING。直接执行 cargo 前请先运行该脚本。协议与全局/授权级配置见授权服务 README。
