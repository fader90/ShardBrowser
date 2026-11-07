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

## 压缩去重快照与封号前数据保全（服务端1.6.45）

Docker日志不代替聊天数据库。默认启动接收请求前、本次启动首次聊天上传后、之后每60分钟生成可完整恢复的时间点快照。1.6.45不再给每个时间点永久保存一整份SQLite文件：数据库按256KiB固定块切分，块内容用SHA256标识并gzip压缩；相同块在整个快照目录仅保存一次，每个时间点保留完整块索引。每份快照无需依赖前一份的索引，不是容易因中间一份缺失而断链的增量链。

### 占用与保留原则

- 新消息、新客户和真实修改版本继续保存；不删除封号账号、唯一历史正文或消息旧版本来压低占用。1.6.48起可清理经覆盖验证的冗余恢复点，见下一节。
- 相同内容块复用，新增变化块压缩；每个索引仍占少量空间。真实数据增加、消息更新、SQLite页移动等仍会增加块，节省比例取决于数据，零存储和无限数据同时保留不是实际可实现的目标。
- 主库仍是完整SQLite。备份和校验期间会产生临时完整库，需预留临时空间（约两份数据库大小外加新增压缩块，分别位于快照目录与容器临时目录）；完成后不永久保留重复全库。当前任务失败会清理自己创建的临时全库；进程崩溃留下的.partial不列为成功快照，不自动触碰其他任务遗留数据。
- 1.6.48自动清理先验证所有已完成快照，保留所需恢复点和唯一业务记录；旧1.6.44全量快照验证后可自动转为相同SHA256的压缩块格式。失败时已写入的块经过24小时宽限且确认无人引用后才回收。
- 每次保存先做SQLite在线备份（包含已提交WAL数据），随后验证块、完整重建SHA256、SQLite完整性与表统计；共享块和索引同步到磁盘后发布。已有块若损坏则报错，不静默覆盖。只有验证过的重复全库才移除；新增唯一记录不删除。
- 这是同机副本，磁盘/主机损毁仍需异机备份。共享块损坏可能影响使用该块的多个时间点，恢复会重新验证而不输出错误正文。请将完整快照目录树定期复制到异机；日志不包含可恢复的聊天正文。
- 定时快照存在间隔，最新一份之后的数据仍依赖主库；只保存实际已上传内容，不补全从未采集的历史，附件只保存链接。

.env已有值保留，不要覆盖，新增项未填时默认生效；修改后重建容器：

```dotenv
BACKUP_SNAPSHOT_ENABLED=true
BACKUP_SNAPSHOT_INTERVAL_MINUTES=60
SNAPSHOT_DATA_DIR=/app/ws-ai-docker/snapshots
```

主库保持原DATA_DIR（通常/app/ws-ai-docker/data/cache.db），工作空间保持原WORKSPACE_ID。Compose将独立快照目录挂载到/snapshots；非Compose使用BACKUP_SNAPSHOT_DIR指定容器内持久路径，默认DB_PATH旁的snapshots目录。关闭BACKUP_SNAPSHOT_ENABLED也关闭该线程的持久事件日志，但不会清除旧快照。

目录结构：

```text
/app/ws-ai-docker/snapshots/
  objects/ab/<64位内容SHA256>.gz   # 所有时间点共享的压缩块，不要单独删除
  snapshot-时间-随机ID/manifest.json  # v2时间点完整索引，没有重复全库
  snapshot-旧版时间-随机ID/database.sqlite  # 旧版v1仍可读取
  events/backup-events.jsonl
```

后台“系统配置 → 聊天数据快照”可查看状态/立即创建，展开每项可看到原始大小和本次新增压缩块字节。索引本身占用不包含在“新增压缩块”中。日志记上传账号和条数、快照开始/成功/失败，不写正文或令牌；10MiB轮转并保留5个历史文件。Docker日志另设10m/5轮转，不影响聊天或快照。

### 下载、校验与恢复

**v2只下载某一个manifest目录不完整，必须连同同级objects目录一起保留；或先导出一份独立全量包再下载。** 不要单独清理共享块。下列示例在原部署目录执行，名称替换为实际完成目录。恢复目标必须全新，既有库拒绝覆盖；不要覆盖运行中的主库。

```sh
# 原地校验v1/v2均支持（v2会临时解压校验，完成后清理临时重建库）。
docker compose exec -T liaoyi-cache node scripts/data-transfer.mjs verify /snapshots/<快照目录名>
# 导出可单独下载的全量备份目录，不依赖共享objects；目标目录必须不存在。
docker compose exec -T liaoyi-cache node scripts/data-transfer.mjs portable /snapshots/<快照目录名> /data/recovery/download-before-ban
# 从任意旧v1或新v2时间点恢复到独立数据库分析。
docker compose exec -T liaoyi-cache node scripts/data-transfer.mjs restore /snapshots/<快照目录名> /data/recovery/restore-before-ban.db
# 包含客户资料、旧消息版本和后台私有记录的逻辑导出。
docker compose exec -T liaoyi-cache node scripts/data-transfer.mjs export /snapshots/<快照目录名> /data/recovery/restore-before-ban.jsonl
# 可选：逐份转换旧v1完整快照。先验证原库和新块重建完全一致，持久化v2索引后才移除重复全库；不删除任何时间点。
docker compose exec -T liaoyi-cache node scripts/data-transfer.mjs compact /snapshots/<旧版完整快照目录名>
# 仅诊断日志，不用于恢复正文。
docker compose logs --tail=100 liaoyi-cache
```

下载portable输出的完整目录后，可以不携带objects；下载原v2目录树时必须包含objects。保留恢复工具1.6.45及以上，1.6.44的旧工具只认识v1；若回滚服务端，保留新版恢复工具单独读取v2，也可先portable输出v1。portable是另外一个独立全量副本，下载归档后可按自身管理流程清理该临时导出，避免长期再重复保存。

已被覆盖且从未留有任何旧副本的内容不会由新版本自动重建；保留原主库、WAL和旧卷，先从独立副本分析，勿删除或覆盖生产数据。


## 1.6.48 自动清理：保留数据，减少冗余恢复点

升级保留原 `.env`、`config/runtime.json`、`WORKSPACE_ID`、`DATA_DIR`、`SNAPSHOT_DATA_DIR` 和令牌。以下默认值即使旧 `.env` 未填写也会生效；修改后重建容器：

```dotenv
BACKUP_SNAPSHOT_ENABLED=true
BACKUP_SNAPSHOT_INTERVAL_MINUTES=60
BACKUP_SNAPSHOT_CLEANUP_ENABLED=true
BACKUP_SNAPSHOT_CLEANUP_INTERVAL_HOURS=6
BACKUP_SNAPSHOT_KEEP_HOURS=24
BACKUP_SNAPSHOT_KEEP_DAYS=30
```

- 启动时执行一次清理，之后每6小时独立调度，不需要新聊天触发；后台“聊天数据快照”显示最近清理及异常。数据库完全相同的启动、定时或手动快照复用已验证恢复点，不重复建目录。
- 按快照清单的UTC时间选取最新一份、最近24小时全部、最近30天每日最新一份、更早每月最新一份。保留规则按已有时间点选取；未采集数据不因此补全。
- 年龄只产生清理候选。先完整重建所有快照，验证每个块、全库SHA256、SQLite完整性、表统计；再逐行比对所有业务表及结构（包括所有工作空间、客户、聊天、消息旧版本、后台私有备注和未知普通业务表，保留业务字段及整数精度；同一消息重复上报的采集/更新时间不作为业务版本，消息正文中的时间字段仍保留）。如果旧快照任一业务记录没有出现在已验证保留快照中，该份额外保留。封号后最新库变空，也不会让仅存在旧快照的记录被删。
- 只有可重新生成的 `cache_entries` 翻译缓存、`chat_message_search_v1` 搜索索引不参与永久历史覆盖判定；保留快照中的缓存原样保留。旧缓存不承诺永久保存，主库缓存TTL不受影响。清理合并的是冗余恢复点，并非保留每一个历史数据库状态；保留数据可能分布于多个恢复点，恢复时可逐份选择。
- 比对用临时磁盘索引，限制内存缓存，工作在快照线程；不会删除或修改主数据库。旧全量快照先验证，再原子替换为相同SHA256的压缩块索引。清理完成点后扫描全部剩余索引；只删除完全无人引用且写入超过24小时的共享块。
- 创建、转换、校验/恢复和清理共用SQLite文件锁；进程退出或崩溃后操作系统自动释放锁。备份操作与清理不会同时改写共享块。`.snapshot-lock.sqlite` 是锁文件，应留在原目录。
- 发现损坏/缺块、符号链接、未知格式、非空WAL或遗留 `.partial` 目录时停止本轮清理并报告 `snapshot_cleanup_failed`。异常快照和临时目录需先检查是否含唯一数据，不自动丢弃。日志仍只记录时间、数量和结果，不记录消息正文或令牌。
- 唯一历史记录额外保留，因此这是保留数据的清理策略，不是磁盘或份数硬上限。目录损坏、介质故障仍需要异机副本。下载/迁移必须包含所有保留索引与同级 `objects`，或使用 `portable` 命令导出单份独立全量备份。

更新后 Docker 日志出现 `snapshot_cleanup_completed`，包含 `checked`、`removedSnapshots`、`removedObjects`、`reclaimedBytes`、`retainedUnique`。没有可清理冗余时返回0是正常结果。清理失败和快照创建失败分开显示；不会因为清理失败停止接收插件上传。
