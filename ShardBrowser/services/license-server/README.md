# niuniu 授权服务 1.2.5

适配 niuniu 2.0.4 的 macOS / Windows 客户端，客户端默认连接 `https://dmg.88honpay.com`。独立 Docker 服务，不修改现有 AI、客户资料同步或浏览器内核。

## 授权规则

- 默认一码一台，创建时可指定 1–100 台；月卡 30 天、年卡 365 天或永久。
- 期限从**首次激活**开始。重复激活同一设备不重新计时、不额外占名额。
- 每次联网签发 Ed25519 JWT，绑定设备及本次请求随机值。客户端只内置公钥。
- 客户端每 15 分钟自动联网续验，网络失败不清除仍有效的签名凭证。离线凭证最长 7 天且不超过付费到期时间。永久授权也需定期联网。
- 到期、停用、解绑或离线宽限结束后，禁止启动新浏览器；不关闭已打开浏览器，不删除资料，继续允许资料管理和导出。
- 停用 / 解绑在下次成功联网续验后生效；联网正常时一般不超过 24 小时，离线时最迟 7 天。客户端“立即联网续验”可立即获取变更。
- 正数续期增加期限，负数减少期限；减期不得导致授权在当前时间或之前到期。
- 设备标识来自 Windows MachineGuid / macOS IOPlatformUUID 的产品专属 SHA-256；不上传原始标识、浏览记录或客户资料。重装 Windows、更换主板等可能需要解绑。

## 本次安装包配套的密钥

客户端信任的公钥在 `public-key.pem`，与仓库 `src-tauri/license-config.json` 相同。
配套私钥及管理令牌只保存在构建电脑的：

```text
/Users/macbock/.config/niuniu-license-owner/license-private.pem
/Users/macbock/.config/niuniu-license-owner/server.env
```

**这些秘密未放进源码、EXE、DMG 或本部署 ZIP。不要重新生成私钥来配现有安装包。**
请通过可信 SSH/SFTP 将配套私钥传到服务器的持久目录 `/var/lib/niuniu-license-owner/license-private.pem`。不要发送到公共仓库。私钥与数据库都需要单独备份。管理令牌由首次运行 `deploy.sh` 时随机生成并保存在该目录的 `server.env` 中。

## Docker 首次部署

1. 将 ZIP 解压到服务器，例如 `/opt/niuniu-license-server`。
2. 首次部署时，通过 SSH/SFTP 将上述私钥传到 `/var/lib/niuniu-license-owner/license-private.pem`。此目录位于源码包之外，后续替换或解压源码不会删除私钥、管理令牌或服务配置。
3. 在 Linux 服务器上运行部署脚本。它会创建并保护持久配置、迁移旧版 `owner/license-private.pem` 和 `.env`；首次部署或旧 `.env` 仍是模板占位令牌时，会自动生成随机管理令牌。有效的已有令牌会保留：

```sh
cd /opt/niuniu-license-server
sudo sh deploy.sh
sudo sh deploy.sh ps
curl --fail http://127.0.0.1:8790/health
```

脚本将私钥设为只读并交给容器的 node 用户（uid 1000），管理环境文件权限为 600。管理后台需要此令牌验证管理员身份；从 `/var/lib/niuniu-license-owner/server.env` 读取 `ADMIN_TOKEN` 登录。服务启动会核对私钥是否匹配客户端公钥；不匹配就拒绝启动。容器以非 root 用户运行，数据库在独立 `license-data` 命名卷中。首次运行会保存 Compose 项目名；旧版配置已有项目名时会保留，使原数据卷继续使用。

## 暂无域名：SSH 隧道

客户端拒绝公网明文 HTTP。当前没有域名时，可通过 SSH 隧道使用服务器 Docker：

```sh
ssh -N -L 8790:127.0.0.1:8790 用户名@服务器IP
```

隧道建立后，在同一电脑：

- 管理后台可打开 `http://127.0.0.1:8790/admin` 或 `http://127.0.0.1:8790/admin/`，两种地址均可直接访问；输入 `/var/lib/niuniu-license-owner/server.env` 中的 `ADMIN_TOKEN`。
- 通过域名或反向代理访问时，也可直接输入 `https://你的域名/admin`；静态页面资源会在浏览器缓存 5 分钟，减少重复打开时的等待。
- 在授权服务部署电脑上，软件“设置 → 软件授权”直接输入激活码并点击激活；授权服务地址由构建配置提供，界面不展示。
- 断开隧道后离线宽限仍然有效，但需要在 7 天内重新建立隧道续验。

这适合当前部署验证。正式分发给客户时应配置可直接访问的可信 HTTPS 地址（域名或具有可信证书的 IP），客户不需要 SSH。不要通过公开 HTTP 传输激活码或管理令牌。

桌面软件状态灯旁仅显示授权域名的子域标签，不显示完整地址；设置页不展示服务地址，激活和续验使用构建时配置及已保存的授权地址。构建客户版本前，将 `src-tauri/license-config.json` 的 `server_url` 设置为客户可访问的 HTTPS 地址，再分别构建 DMG / EXE。当前默认地址为 `https://dmg.88honpay.com`，状态标签显示 `dmg`。已有版本保存的 `http://127.0.0.1:8790` 默认地址会升级迁移到新默认地址；其他自定义服务地址保持不变。

## 管理操作

1. 新建授权：输入客户备注、期限和设备数量。激活码只显示一次，数据库只保存其哈希；请保存后再交给客户。
2. 编辑授权：可更改客户备注、设备上限，以及首次激活前的天数、已激活授权的到期时间或永久状态。设备上限不能低于当前绑定数。
3. 批量操作：每次最多选择 100 份授权，可批量续期、停用 / 恢复或调整设备上限。提交前会显示逐项预览；永久授权在批量续期时跳过，停用状态不会因续期自动解除。若有记录已变化或任何上限低于绑定设备数，整个批次取消。
4. 续期：已激活授权正数从 `max(当前到期时间, 现在)` 增加所选天数，负数从现有到期时间减去天数但不能减至当前时间或之前；未激活授权增减首次激活后的可用天数且至少保留 1 天。可在单份编辑中改为永久。
5. 停用 / 恢复：保留设备绑定，服务签发对应状态，客户端联网后执行。
6. 解绑：保留原授权和到期时间，释放设备名额，旧设备收到停用凭证。新设备用原码激活。
7. 刷新列表或退出后台不会暴露完整激活码 / 激活令牌。管理令牌保存在当前标签页的会话存储中，刷新页面后会先验证令牌再恢复后台；退出或关闭标签页后清除。令牌不写入 Cookie 或长期本地存储。

API：`POST /v1/activate`、`POST /v1/refresh`；管理 API `/v1/admin/licenses`（GET、POST）、`POST /v1/admin/licenses/bulk`、`POST /v1/admin/licenses/:id`、`POST /v1/admin/licenses/:id/bind`、`POST /v1/admin/licenses/:id/delete`、`GET /v1/admin/public-key`。管理请求使用 `Authorization: Bearer <ADMIN_TOKEN>`。绑定只登记设备标识并占用名额，目标设备仍必须输入激活码完成签名激活；删除仅允许已停用且无绑定设备的授权。批量 API 必须先以 `dry_run: true` 预览，再携带记录 revision 提交；单项编辑也可携带 `expected_revision` 防止覆盖并发更新。服务限流默认每来源 IP 每分钟 120 次（不信任客户端提供的转发 IP）。

## 数据备份和升级

数据库为 SQLite WAL，容器重建和 `docker compose down` 不删除命名卷。**不要执行 `down -v`**。
小规模部署可短暂停止服务后备份整个数据卷；或使用 SQLite 的在线备份 API，不能在写入时仅复制 `licenses.sqlite` 而漏掉 WAL。停服期间客户端继续使用尚有效的离线凭证。

升级：把新版 ZIP 覆盖解压到原部署目录，例如 `unzip -o 新版.zip -d /opt`，然后运行 `sudo sh deploy.sh`。不要删除 `/var/lib/niuniu-license-owner`，也不要执行 `docker compose down -v`；脚本会复用原私钥、管理令牌、Compose 项目名和命名卷，无需每个版本重新传密钥或配置。密钥丢失后无法为现有安装包签发新凭证；请保留独立的加密备份。

## Docker 日志

服务会将授权业务请求写入 Docker 日志，格式为一行 JSON，例如：

```text
{"event":"request","method":"POST","path":"/v1/refresh","status":200,"trigger":"periodic","duration_ms":12.34}
```

`trigger` 的含义：`periodic` 是客户端定时续验，`manual` 是设置页手动续验，`activate` 是首次激活，`recovery` 是续验凭据失效后的自动恢复激活。日志只包含请求路径、结果码和耗时，不包含激活码、管理令牌、设备标识或客户端 IP。`/health` 和后台静态文件请求不记录，避免健康探测刷屏。

查看日志：

```sh
sh deploy.sh logs -f --tail=200
```

只筛选续验：

```sh
sh deploy.sh logs --tail=500 | grep '"path":"/v1/refresh"'
```

## 验证

需要 Node.js 24；运行 `npm test`。仓库的 `cargo test --lib licensing::tests` 还会启动临时 Node 服务，实际验证 Rust 客户端激活、共享启动入口限制、到期、续期、解绑、离线及凭证重放防护，不接触现有用户资料。

客户端采用本地快速校验；联网状态灯单独每 15 秒探测健康接口，授权状态每 15 分钟续验，网络超时 12 秒。不会在网页每次请求时校验，不向内核插入授权扩展，不扫描用户配置目录。

## 边界

本授权控制 niuniu 启动器创建的浏览器进程，不能阻止用户手动运行独立内核，也不替代 AI/同步服务自己的鉴权。离线授权不能即时撤销，能修改本地程序和系统时间的攻击者也不能仅靠客户端绝对防止；服务端能力应继续独立鉴权。

## 百万条数据与服务器迁移

已加入服务端查询索引、独立读取线程和一致性备份/恢复工具。迁移步骤、配置与密钥保留要求、性能限制见 [DATA-MIGRATION.md](DATA-MIGRATION.md)。
