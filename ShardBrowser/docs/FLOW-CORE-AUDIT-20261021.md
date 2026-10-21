# 2026-10-21 流程、提示与内核巡检

本次检查基于分支 `codex/package-niuniu-2.0.4-1724` 的当前工作区（含此前未提交改动）。
桌面版本 2.1.10，内置插件 1.7.40。测试使用隔离目录、临时数据库、本地代理服务和专用容器，不导入覆盖真实用户工作区。

## 本次修复

| 范围 | 发现的问题 | 处理 |
| --- | --- | --- |
| 内核更新 | 下载前先删除旧内核；下载或解压失败会失去可用内核 | 先下载和解压到独立目录，再备份旧内核并安装；品牌校验失败时恢复旧内核及标记 |
| 更新与浏览器并发 | 更新内核时仍可能启动配置或修改其运行文件 | 内核安装沿用独占操作锁，已有浏览器或其他工作区操作存在时拒绝更新 |
| 解压错误 | Unix 解压子进程被信号终止时，退出码被转换为 -1 并误当成功 | 仅接受退出码 0、1；其余明确报错 |
| 下载与可执行权限 | 下载缺少明确总超时，修复执行权限会扫描整个旧 runtime | 增加连接/总超时；只处理本次解压目录 |
| 导出大小提示 | 原始数据 93.8 MB 容易被理解为 ZIP 文件大小 | 中英文完成提示明确原始数据量；预览标签改成“解压后数据量” |
| 导入确认 | 未清楚说明导入会替换当前工作区 | 明确替换范围及先导出现有数据的操作，保留跨系统 Cookie/密码限制说明 |
| 客户字段回归 | 新版归一化函数新增个人偏好依赖，跨模块夹具未加载该依赖 | 加载真实个人显示函数及对应夹具，不削弱客户字段保留断言 |
| 管理台状态回归 | 测试未模拟浏览器 AbortSignal.any，登录状态测试超时 | 补齐浏览器 API 夹具，恢复旧会话 401、刷新和导出范围验证 |
| 容器启动回归 | 默认镜像固定为已淘汰版本 1.6.17 | 镜像标签跟随 package.json；仍支持 ADMIN_TEST_IMAGE 指定隔离镜像 |

内核更新仅操作运行时的两种内核目录和品牌标记；授权、配置、插件缓存及浏览器用户数据不会被更新事务移除。
当自动恢复本身失败时，错误包含保留旧内核的备份路径，不自动删除唯一恢复副本。
内核更换需要额外磁盘空间暂存新旧版本。此事务保证正常错误返回时可回滚，不等同于掉电/强制终止情况下的完整崩溃恢复。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| Rust 完整功能回归（默认 automation 启用） | 107 通过，2 项原有用例跳过 |
| Rust 不含 automation 回归 | 76 通过，2 项原有用例跳过 |
| 插件测试 tests/*.test.cjs | 84 通过 |
| AI/客户服务 tests/*.test.js | 68 通过 |
| AI 管理台 DOM 流程 | 23 通过 |
| AI 管理台状态专项脚本 | 6 个场景通过 |
| AI 服务 Docker 构建与启动/重启验证 | 构建成功，2 项测试通过 |
| AI 管理台真实 Chrome 全屏交互 | 1440×950、390×844 通过；100 条已加载消息保持完整 |
| 授权服务 tests/*.test.mjs | 33 通过 |
| 授权管理台真实 Chrome 测试 | 12 通过 |
| 授权代理真实协议联调 | 6 通过 |
| 前端 TypeScript、i18n 检查、生产构建 | 通过，1537 个文案键完整 |
| runtime.rs Rust 格式及 git diff --check | 通过 |

完整 Rust 测试覆盖运行中数据保护、ZIP 校验、目录别名导入、授权激活/离线/解绑、代理链错误不降级直连、HTTPS/Hysteria2 认证、WebGL 能力匹配和自动化边界。
新增内核更新测试覆盖：缺少新内核目录时不改旧版、品牌处理失败恢复旧版及标记、更新成功清除过期内核文件且保留无关资源。

跳过用例为真实公共 IP 请求和需要可销毁完整 Chromium bundle 的品牌重写演练。
本次没有运行 Windows 原生构建，也没有对外部网站账号执行登录迁移；已有自动化通过不代表所有网站会话或所有 GPU 特性都已逐一实测。
本轮检查的是启动器对现有 Chromium/sing-box 的集成，没有升级或重写 Chromium 内核本体。

## 可复用验证入口

需要使用 Node 24；本机默认 Node 20 不能运行授权服务的 node:sqlite 测试。
从 ShardBrowser 目录运行：

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib
npm run check:i18n
npm run build
node --test services/license-server/tests/*.test.mjs
```

从 AI 服务目录运行：

```bash
node --test tests/*.test.js
node --test tests/admin-ui.test.cjs
node tests/admin-state.test.cjs
docker build --pull=false -t niuniu-admin:1.6.41 .
ADMIN_TEST_IMAGE=niuniu-admin:1.6.41 node --test tests/docker-startup.test.cjs
```

DOM 测试需能解析 jsdom；真实浏览器测试需 Playwright 和 Chrome；代理联调需 PROXY_ENGINE_PATH 指向已打包的 sing-box。
以上 Docker 标签对应本次版本，服务升级后使用 package.json 的当前版本。
