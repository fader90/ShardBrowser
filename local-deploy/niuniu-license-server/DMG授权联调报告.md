# DMG 授权实机联调结果

测试日期：2026-10-18 16:52:26（北京时间）。

## 本地部署

- 来源：`artifacts/niuniu-license-server-1.0.0.zip`，实际解压后构建 Docker，未用模拟服务。
- Compose 项目：`niuniu-license-local`。
- 部署目录：`/Users/macbock/Downloads/ShardX/local-deploy/niuniu-license-server`。
- 服务地址：`http://127.0.0.1:8790`。
- 管理后台：`http://127.0.0.1:8790/admin/`。
- 健康检查：`http://127.0.0.1:8790/health`。
- 管理令牌保存在部署目录 `.env` 的 `ADMIN_TOKEN`；私钥保存在 `owner/license-private.pem`，未写入报告。
- 命名数据卷：`niuniu-license-local_license-data`；停止/重启不删除数据。

## 测试激活码

```text
NN-CCC15A5B-947FCAEC-68320BE7-B7AC7CC5-7E7CD2BB
```

期限：30天，从首次激活开始。默认1台，当前已绑定本机 Mac。
到期时间：2026-11-17 16:31:19（北京时间）。

## 实机验证

直接从交付 DMG 挂载应用启动，非开发预览或 IPC 模拟；安装目录中的2.0.4可执行文件与DMG逐字节一致。

| 验证项 | 结果 |
|---|---|
| 未激活时从界面启动测试配置 | 被Rust后端拦截，显示unactivated |
| 在DMG授权页填写本地地址和测试激活码 | 激活成功，界面显示授权有效、到期时间与离线期限 |
| 激活后启动真实内核 | 成功，新窗口和首页显示niuniu，可加载本地health页面 |
| 后台停用，仅操作本次测试授权 | 点击立即联网续验后显示revoked |
| 停用后已打开的浏览器 | 保持运行，可继续导航加载页面 |
| 停用后关闭并尝试重新启动 | 被Rust后端拦截，显示revoked |
| 后台恢复后客户端立即续验 | 恢复有效 |
| 停止Docker服务，客户端立即续验 | 报连接失败但保留有效授权 |
| 服务停止期间退出并重启DMG应用，再启动测试配置 | 成功，内置首页正常，说明离线凭证跨进程持久化有效 |
| Docker恢复并再次联网续验 | 成功 |
| 相同激活码用模拟的第二台设备标识激活 | HTTP409 device_limit；未增加第二台绑定 |
| 实际浏览器chrome://extensions详情 | niuniu插件1.7.18已自动加载并启用 |
| 原有Ws1、Ws2配置定义逐文件SHA-256 | 与测试前完全一致 |

未更改系统时间、未伪造实际授权到期，不将短时断线测试等同于实际等待7天；到期边界已由此前自动测试覆盖。本轮只测试DMG，未操作Windows EXE。

## 结束状态

服务继续运行，测试授权已恢复有效。测试配置“授权联调-DMG-20261018”保留供复核；测试内核已停止。原有两个配置未启动、未修改。

## 常用命令

在部署目录执行：

```sh
docker compose -p niuniu-license-local ps
docker compose -p niuniu-license-local stop
docker compose -p niuniu-license-local start
```

不要运行 `down -v`，它会删除授权数据库卷。当前不需要域名或SSH隧道，本机直接连接8790。

测试结束后已退出并卸载DMG挂载，返回 `/Applications/niuniu.app`，再次在设置页确认“授权有效”。本地Docker仍为healthy，保留测试激活码和独立测试配置供继续复核。
