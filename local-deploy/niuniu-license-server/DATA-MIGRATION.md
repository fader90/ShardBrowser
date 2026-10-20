# 数据扩容、备份与迁移

## 本次实现与边界

授权后台使用服务端游标分页，每页 1–100 条；排序、筛选、搜索在数据库执行，浏览器最多缓存 10 页。设备历史每次加载 100 条。概览是全库统计，最多缓存 30 秒；列表与设备明细不共用这份统计缓存。旧版无分页管理接口最多返回 100 条，完整遍历请使用新版分页接口或数据库导出。后台 CSV 明确只导出当前页/当前页所选记录。

授权搜索使用三元字符全文索引，关键词至少 3 个字符，覆盖客户备注、码摘要、设备名称、设备标识，授权编号支持精确查找。搜索可覆盖全部记录，已取消“只检索最新 2000 条”的限制。创建、修改、删除时事务内更新搜索索引。

聊天查询保留原有每页 100 条和稳定消息游标，增加按工作空间、账号、会话及消息顺序的索引；至少 3 字的消息关键词先用三元字符索引缩小范围，再核对原有字面子串条件，正文、原文、译文、AI 分析、建议、引用均参与搜索。1–2 字的聊天搜索保留原有兼容行为，仍需扫描当前范围，宽泛搜索可能较慢。账号、客户目录的聚合与客户资料搜索仍需按实际数据分布评估。

两套服务的管理查询都在独立读取线程中执行，并限制待处理请求数；写入、授权签发和 AI 网络请求不与大查询共用同一个 JavaScript 执行线程。SQLite 仍是单机数据库，单写入者、磁盘带宽、索引大小和查询命中数仍限制吞吐。百万条记录与百万用户同时在线是不同目标。本次没有实现 PostgreSQL 集群，也不承诺无限并发。

首次升级启动时会事务内建立索引并回填已有记录，不删除业务数据；数据越多，首次启动和临时磁盘占用越大。建议先在迁移快照上验证升级，再安排维护窗口。后续启动检测索引已存在，不重复回填。

## 迁移工具

两套部署包均包含 `scripts/data-transfer.mjs`，提供：

```sh
node scripts/data-transfer.mjs backup license /data/licenses.sqlite /data/license-snapshot-20261019
node scripts/data-transfer.mjs backup chat /data/cache.db /data/chat-snapshot-20261019
node scripts/data-transfer.mjs verify /data/chat-snapshot-20261019
node scripts/data-transfer.mjs restore /data/chat-snapshot-20261019 /data/cache.db
node scripts/data-transfer.mjs export /data/chat-snapshot-20261019 /data/chat-export.jsonl
```

上面是两套服务分别使用的命令示例。授权工具运行在其 Node 24 镜像；聊天工具运行在其已安装 `better-sqlite3` 的镜像。`backup` 的目录、`restore` 的数据库路径、`export` 的文件都必须尚不存在；工具拒绝覆盖已有数据。恢复目标也不能存在同名 `-wal` / `-shm`。不要为了恢复直接删除唯一生产数据库。

`backup` 使用 SQLite 在线备份接口，包含 WAL 中已提交的数据。生成 `database.sqlite` 与 `manifest.json`，核对 SHA-256、SQLite 完整性、外键关联、业务表行数、首尾 rowid 和工作空间。`restore` 在新路径写完并验证后才发布数据库，保留原有主键、消息 rowid、客户 revision、工作空间与账号归属；分页与增量同步游标不会因重新插入而改变。

`export` 从已校验快照逐行写 JSONL，包含表结构和原始字段，不将全库加载到内存。它供长期归档与以后数据库转换使用；转 PostgreSQL 等需要另做字段类型、约束、游标和导入校验适配，不能把 JSONL 当作已经完成数据库引擎迁移。

## 授权服务：换服务器

1. 在原服务运行中生成快照：

```sh
sh deploy.sh ps
docker compose --env-file /var/lib/niuniu-license-owner/server.env exec -T niuniu-license node scripts/data-transfer.mjs backup license /data/licenses.sqlite /data/license-snapshot-20261019
docker compose --env-file /var/lib/niuniu-license-owner/server.env cp niuniu-license:/data/license-snapshot-20261019 ./license-snapshot-20261019
```

如果生产使用自定义 Compose 项目名，以上所有 `docker compose` 命令都需加相同 `-p 项目名`；以原 `server.env` 的 `COMPOSE_PROJECT_NAME` 为准。

2. 另行安全迁移整个 `/var/lib/niuniu-license-owner`，包括 **原签名私钥、server.env**；不要生成新私钥。迁移 HTTPS 域名和反向代理配置。数据库快照不包含这两个 owner 文件；只复制数据库不能恢复签发身份。
3. 在新服务器准备部署目录和全新的数据卷，先恢复再启动服务。例如同一 Compose 项目下执行：

```sh
docker compose --env-file /var/lib/niuniu-license-owner/server.env build
docker compose --env-file /var/lib/niuniu-license-owner/server.env run --rm --no-deps --user 0 --entrypoint sh -v "$PWD/license-snapshot-20261019:/restore:ro" niuniu-license -c 'node scripts/data-transfer.mjs restore /restore /data/licenses.sqlite && chown 1000:1000 /data /data/licenses.sqlite'
sh deploy.sh
```

恢复命令只在此一次性容器中使用 root，以读取主机复制的受限快照；完成后将数据库交回 uid 1000，正常服务仍按原容器用户启动。

4. 新服务检查 `/health`、后台授权数量、设备绑定、现有客户端续验。旧服务器保留到验证完成。如果备份后旧服务继续接收写入，切换前须暂停旧服务写入并再做最后快照，保证切换点之后不漏数据。

## 聊天服务：换服务器

1. 在原部署目录执行：

```sh
docker compose exec -T liaoyi-cache node scripts/data-transfer.mjs backup chat /data/cache.db /data/chat-snapshot-20261019
docker compose cp liaoyi-cache:/data/chat-snapshot-20261019 ./chat-snapshot-20261019
```

2. 同时安全迁移原 `.env`、`config/runtime.json`、**原 WORKSPACE_ID**、Compose 项目名及 HTTPS 配置。数据库与数据归属依赖 WORKSPACE_ID；换成默认值会进入另一个工作空间，不能用修改 ID 代替迁移。原账号 JID、客户 JID、消息 ID、客户 revision 和标签全部保留。
3. 在目标新卷中恢复，目标服务暂不启动：

```sh
docker compose build
docker compose run --rm --no-deps --user 0 --entrypoint sh -v "$PWD/chat-snapshot-20261019:/restore:ro" liaoyi-cache -c 'node scripts/data-transfer.mjs restore /restore /data/cache.db && chown 1000:1000 /data /data/cache.db'
docker compose up -d
```

4. 检查账号数、客户标签与备注、聊天条数、原文/译文、分页游标、继续增量上传。快照保留所有已保存消息字段及附件链接；链接所指的外部附件文件不在数据库里，临时或失效链接不能靠数据库迁移恢复。
5. 在线备份不会自动停止插件继续上传。最终切换时先暂停上传/旧入口，生成最后快照，验证目标后再恢复上传，避免两个服务器各自接收一部分新记录。工具不自动合并两个运行中的数据库。

快照与 JSONL 含客户数据以及授权凭据摘要，权限默认 600/700。数据库与配置均应保存在受控备份位置，不放入公开部署 ZIP。迁移期间保留原卷和原配置；不要执行 `docker compose down -v`。
