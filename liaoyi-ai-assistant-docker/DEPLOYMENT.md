# niuniu 统一 Docker 部署（1.6.45）

从1.6.35起只发布一份服务ZIP；本地与远程使用相同代码、相同Compose文件，地址与端口由`.env`决定。一份插件默认普通翻译与AI使用`http://10.0.0.10:8999`，客户资料/聊天同步使用`https://browser.88honpay.com`。

## Docker 基础镜像 401

如果构建日志出现下面这类错误：

```text
failed to resolve source metadata for docker.io/library/node:22-bookworm-slim
... docker.fnnas.com ... 401 Unauthorized
```

这不是本服务 Dockerfile 或 Node 依赖错误，而是远程 Docker 守护进程把 Docker Hub 请求转发到 `docker.fnnas.com`，该镜像代理拒绝了匿名 `HEAD` 请求。

在发生错误的 Docker 主机上检查：

```sh
docker info | sed -n '/Registry Mirrors:/,/Live Restore/p'
docker pull docker.io/library/node:22-bookworm-slim
```

如果输出包含 `docker.fnnas.com`，在 NAS 的 Docker/容器引擎设置中删除该 Registry Mirror，或修正该镜像代理的认证配置，然后重启 Docker 引擎。Linux 主机通常检查 `/etc/docker/daemon.json` 中的 `registry-mirrors`，修改后执行：

```sh
sudo systemctl restart docker
docker pull docker.io/library/node:22-bookworm-slim
docker compose build --pull
```

如果镜像已经由管理员预先拉取成功，可以在镜像缓存不变的前提下暂时执行 `docker compose build --pull=false`；没有本地镜像缓存时，必须先修复镜像源或从可信的 Docker Hub 网络执行 `docker pull` 后再构建。不要把 `docker.fnnas.com` 写进本项目的 `.env`，它是 Docker 引擎级设置，不是应用配置。

## 首次部署：本地

复制`.env.example`为`.env`，设置至少24字符的`CACHE_API_TOKEN`，再设置：

```dotenv
PUBLISH_ADDRESS=0.0.0.0
PUBLISH_PORT=8999
CONTAINER_NAME=niuniu-local-ai-docker-8999
COMPOSE_PROJECT_NAME=niuniu-local-ai-docker-8999
```

执行`docker compose up -d --build`。本机局域网IP为10.0.0.10时，访问`http://10.0.0.10:8999/admin/`；部署到其他机器时填写该机器真实IP。0.0.0.0是监听地址，不能作为插件服务地址。

## 首次部署：远程

同一份ZIP复制到远程独立目录，`.env`填写：

```dotenv
PUBLISH_ADDRESS=127.0.0.1
PUBLISH_PORT=8787
CONTAINER_NAME=niuniu-remote-ai
COMPOSE_PROJECT_NAME=niuniu-remote-ai
```

设置远程自己的`CACHE_API_TOKEN`，HTTPS反向代理转发到127.0.0.1:8787，对外域名例如`https://browser.88honpay.com`。本地与远程分别使用自己的配置与`DATA_DIR`。

## 插件连接目标

默认三套连接分别为：普通翻译=http://10.0.0.10:8999，AI=http://10.0.0.10:8999，资料/聊天=https://browser.88honpay.com。插件已预置访问令牌；每个目标服务的CACHE_API_TOKEN必须与插件该项令牌一致，不同服务也可分别改用不同令牌。

后台下发连接时，按`.env.example`模式B分别填写`TRANSLATION_DOCKER_URL/TOKEN`、`AI_DOCKER_URL/TOKEN`、`SYNC_DOCKER_URL/TOKEN`。若三项共用同一实际服务，只填`DOCKER_SERVICE_URL`即可，默认使用本服务CACHE_API_TOKEN；若统一地址指向其他服务，则填写DOCKER_SERVICE_TOKEN为该目标的真实令牌。单项显式地址优先，跨地址不会继承统一令牌。首次连接至少需要插件能访问当前管理源；后台无法给尚未连接的插件自动建立连接。

## 已有部署升级与数据迁移

1.6.40起数据库使用宿主机 bind mount，默认目录为`/app/ws-ai-docker/data`，容器内路径仍是`/data/cache.db`。删除或重建容器不会删除宿主机数据。旧版本的聊天、客户资料和缓存可能还在Docker命名卷中，升级前必须先迁移；脚本会停止旧容器、复制整个`/data`（包括SQLite WAL文件）、检查`integrity_check`，再将目录原子放到目标位置。失败会清理临时副本并重新启动旧容器；旧Docker卷始终保留。

先在原部署目录解压新包，保留现有`.env`和`config/runtime.json`：

```sh
cd /app/ws-ai-docker
unzip -o liaoyi-ai-assistant-docker-server-1.6.45.zip \
  -x 'liaoyi-ai-assistant-docker/.env' 'liaoyi-ai-assistant-docker/config/runtime.json'
cd /app/ws-ai-docker/liaoyi-ai-assistant-docker
sh scripts/migrate-data-volume.sh liaoyi-shared-cache /app/ws-ai-docker/data
```

若容器名不是`liaoyi-shared-cache`，将第一个参数换成实际名称。可用`docker ps -a --format '{{.Names}}'`查看。迁移期间旧容器会停止；成功后在原`.env`中确认`DATA_DIR=/app/ws-ai-docker/data`，并保留原有`PUBLISH_ADDRESS`、`PUBLISH_PORT`、`CONTAINER_NAME`、`COMPOSE_PROJECT_NAME`、`WORKSPACE_ID`和令牌，然后执行：

```sh
docker compose build --pull=false
docker compose up -d --force-recreate
curl -fsS http://127.0.0.1:8787/health
docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Source}}{{end}}{{end}}' liaoyi-shared-cache
```

挂载检查应显示`bind /app/ws-ai-docker/data`。本地8999部署把健康检查地址改为`http://127.0.0.1:8999/health`。确认后台聊天和客户资料可见后，再自行决定是否清理旧卷；本次升级不需要、也不会删除旧卷。不要执行`docker compose down -v`，不要让两个服务共用数据库目录。

## 不同服务版本并行运行

Compose用“项目名 + 服务名”识别服务，`CONTAINER_NAME`只设置Docker显示的容器名。1.6.37起，显式`COMPOSE_PROJECT_NAME`优先；未设置时，自定义`CONTAINER_NAME`自动作为Compose项目名；两者都未设置时沿用`liaoyi-ai-assistant-docker`兼容旧目录。容器名为`niuniu-local-ai-docker-8999`时会使用独立Compose项目，不会替换v1.3.4项目中的`liaoyi-cache`服务；1.6.40起还需为每套服务设置不同的`DATA_DIR`。

旧版命名卷由Compose项目名决定；可从`docker inspect`的`com.docker.compose.project`标签确认。1.6.40迁移后数据库位置固定由`DATA_DIR`决定，改项目名不会移动数据库。不同服务不能共用同一个SQLite数据目录。

Docker直连模式下，服务商、语言方向、自动翻译、AI提示词/上下文、模型、缓存和备份采集策略均以此服务的热配置为准；客户显示默认值由服务端提供，但个人客户显示开关仍保存在本机。插件还保留连接信息、输入框实时翻译方式/语言和悬浮时间显示的本地偏好。旧版保存在插件端的AI/翻译个人快照会被忽略但不删除。

模型/缓存热更新与其他业务说明见HOT_CONFIG.md。`.env`连接字段、监听字段改变后重建容器；后台保存的runtime.json同名secrets优先，若.env变更未生效请检查服务器覆盖值。

---

以下为历史功能与兼容说明；当前版本和部署入口以上述说明为准。

# niuniu 永久资料、聊天备份与热配置（1.6.31）

当前发布：Docker **1.6.31**、远程插件 **1.7.27**、本地 Docker 插件 **1.7.28**、桌面程序 **2.1.1**。桌面包内置插件版本以桌面包说明为准。

升级后执行 `curl -fsS http://127.0.0.1:8787/health`，应返回 `service: "niuniu-gateway"`、`version: "1.6.31"`。仅更新插件或文档不会更新正在运行的服务器；服务端代码更新后需在原部署目录执行 `docker compose up -d --build --force-recreate`，保留原配置和数据卷。

## 1.6.14 SOCKS5 上游代理

智谱翻译（含兜底）和模型列表固定直连，包括自定义 `ZHIPU_API_BASE_URL`；其他外部 AI、翻译和 TTS 请求通过同一个可选 SOCKS5 出口。首次部署在 `.env` 设置：

```dotenv
SOCKS5_PROXY=socks5://127.0.0.1:1080
# 认证示例：socks5://username:password@127.0.0.1:1080
```

用户名和密码需要按 URL 规则编码。也可以在 `config/runtime.json` 的 `secrets.SOCKS5_PROXY` 中热更新；该值不会回传客户端。`POST /v1/service/status` 的 `socks5Proxy` 只返回 `configured` 和 `valid`，不返回代理地址或凭据。

`.env` 的代理值由 Compose 注入，修改后执行 `docker compose up -d --force-recreate`；修改 `runtime.json.secrets` 下一次请求读取。代理必须允许 Docker 容器连接，并支持 SOCKS5 CONNECT；未配置时服务保持直连。

## 1.6.13 8787 系统配置编辑

管理台“系统配置”页面提供两种编辑方式：

- **显式配置**：用开关、下拉框、数字输入和提示词输入调整远程备份、AI/缓存、普通翻译、客户显示和常用提示词；只提交实际改动的字段，未改动的默认值不会强行写入配置文件。
- **配置文件**：直接编辑完整 `runtime.json` 业务区，适合批量调整或设置表单未展示的字段；保存前仍由服务端校验。

两种方式共用同一个保存接口，保存保留原文件的 `_comments` 与 `secrets`，以临时文件原子替换；非法 JSON、未知区/字段或超范围值会拒绝，不覆盖上一份有效配置。业务热字段下一次相关请求生效。

页面不回显已有密钥值；配置文件页底部的密钥与上游地址区采用只写方式，可保存新值或删除服务器覆盖。访问令牌、端口、数据库路径、工作空间、Compose/Dockerfile 参数仍不在页面修改。Compose 项目目录现在需要可写挂载；Linux 主机请确认容器运行用户有目录和 `config/runtime.json` 写权限。不能写入时页面会显示错误，手动编辑和旧配置仍保留。

## 1.6.13 自动上传与更新

默认聊天周期5秒，配合插件1.7.19实现已加载会话消息的自动采集、先持久化入队、分批上传和恢复重试。8787客户资料页默认每5秒检测数据变化；聊天记录阅读页保持当前消息和滚动位置，不自动重绘，点击“刷新数据”加载新消息。自定义间隔仍按原设置；统一间隔可热配置backup.intervalSeconds=5。覆盖范围与未实现项见REALTIME_BACKUP_AUDIT.md。升级需核对服务域名实际/health版本，重新加载插件并刷新WhatsApp，不改变原数据卷。

## 1.6.11 客户资料完整性

后台补全客户联系统计、资料时间和8项已保存显示设置，消息统计区分插件记录与Docker备份条数。标签在目录和详情展示实际色标，TXT/JSON资料导出均可包含标签颜色、排序与未选项，统计和显示设置有独立导出开关。取消身份字段后，标签归属和文件名也不包含账号/客户JID。详情见CUSTOMER_DATA_AUDIT.md。配合插件1.7.17，将自动变化的联系统计写入同步队列；服务器更新后重新加载插件并刷新WhatsApp。

## 1.6.9 客户独立标签

插件1.7.16按客户建立标签库。标签的名称、颜色、顺序和所属客户随`tag:<独立ID>`同步，资料中的`tagIds`保存已选项。取消勾选只改变选中关系，独立标签仍备份；删除则仅删除该客户的标签。旧共享标签按原有绑定复制，不删除历史记录。

8787管理台客户详情显示“标签”和“客户独立标签库”，后者标明已选/未选。资料导出的标签字段包含`tags`与`tagCatalog`。没有聊天备份也可同步和查看资料。账号、工作空间与客户JID同时限定资料归属；客户1的标签不会成为客户2的选项或命中客户2的标签搜索。服务端更新后还需重新加载扩展并刷新WhatsApp；保留.env、runtime.json、Compose项目名与数据卷。

## 1.6.8 管理台操作

左侧选择登录账号，再选择“客户资料 / 聊天记录 / 数据导出”。客户资料页显示完整目录，点击客户打开资料详情，底部可进入聊天或导出；“返回列表”关闭详情。聊天和导出使用同一所选客户与账号。移动端通过顶部“切换 / 功能菜单”打开账号和导航，通过“返回列表”回到客户目录。

“刷新数据”保留账号、客户、客户筛选、消息关键词与方向；管理令牌在当前浏览器会话内刷新页面自动恢复，点击退出后清除。聊天记录阅读页不自动重绘，避免阅读时页面持续移动。统计中的“客户资料”与“聊天会话”单独计数。客户资料由独立 `/admin/api/customer` POST 接口读取，聊天失败可重试，不影响已读取的资料。资料导出独立于消息，标签与身份字段均可取消勾选。聊天导出使用上方显示的已应用筛选范围；无消息时不生成空聊天文件。管理页提供只读查询、配置编辑和导出，数据资料编辑仍在插件完成。

## 服务器端可视化管理台（新增）

服务器部署完成后，用普通浏览器打开 `https://你的服务域名/admin/`，服务首页 `/` 也会跳转到这里。本机可使用 `http://127.0.0.1:8787/admin/`。页面直接读取 Docker 数据卷中的备份，不需要 WhatsApp 登录态或插件。

1. 输入管理令牌：优先使用 `.env` 中的 `BACKUP_ADMIN_TOKEN`；未设置时使用现有 `CACHE_API_TOKEN`。无需增加必填配置。如果设置独立管理令牌，至少24字符，执行 `docker compose up -d --force-recreate` 后生效，不属于业务热配置。
2. 页面顶部展示当前 `WORKSPACE_ID` 的账号总数、会话总数、消息总数与最近备份时间。
3. 左栏展示所有已备份/已同步资料的登录账号，包含账号 JID、可识别手机号、会话数、消息数和最近备份时间。输入登录号码或所属客户的姓名/号码查找账号。仅有同步资料、尚无聊天备份的账号显示0个会话。
4. 点击账号，在“客户资料”页查看该账号的完整客户目录，包括只有资料而无聊天备份的联系人。关系按“工作空间 + 登录账号 JID + 客户会话 JID”确定，同名不关联，相同 JID 跨账号仍是独立资料。列表支持关联状态筛选，以及姓名、号码、标签、备注和聊天内容搜索。点击客户打开详情，阶段、意向、备注和标签直接可见；展开“关联与同步信息”核对工作空间、资料键、两边名称和时间。“查看聊天记录”进入独立阅读区。
5. 在“数据导出”页分别导出客户资料或聊天，字段可选，格式为 TXT / JSON。聊天默认自动分页导出当前关键词和方向匹配的全部备份，最多50,000条；超过上限不生成不完整文件。取消“导出全部匹配结果”后仅导出已读取消息。勾选“账号 / 会话 / 消息 ID”时，聊天 JSON 携带 `workspace`、`ownerAccountId`、`contact.account`。仅有资料的客户可独立导出资料，无需备份聊天。

账号/会话/消息列表每页100条，点击对应“加载更多”继续。管理台以备份入库顺序展示消息，保留来源页面的原始时间字符串，不推断完整时间轴。未备份的字段不会在这里自动补全；`@lid` 是隐私标识，不推测手机号。附件只显示链接，不下载文件。

管理台提供查询、热配置编辑和导出。接口只接受管理令牌，请求令牌不放入URL，不写浏览器永久存储，只写当前会话的 `sessionStorage`；刷新当前会话自动恢复，退出管理台或会话结束后清除。独立管理令牌只用于管理接口，不能用于插件写入接口。

升级步骤：保留原目录中的 `.env`、`config/runtime.json` 和数据卷，更新 `server.js`、`proxy.js`、`admin-store.js`、`admin/`、`Dockerfile`、`docker-compose.yml` 后执行 `docker compose up -d --build`。已有数据无需迁移。HTTPS反向代理需转发整个服务（至少 `/admin/`、`/admin/api/`、`/v1/`、`/health`），并保留 `Authorization` 请求头。服务器日志不记录聊天正文、API Key 或代理凭据。

管理接口：`POST /admin/api/overview`、`/accounts`、`/chats`、`/messages`，均需管理 Bearer Token。`accounts` 接受 `{query,after}`；`chats` 接受 `{accountId,query,after}`；`messages` 接受 `{accountId,chatId,query,direction,after}`。所有结果始终限制在该部署固定工作空间中。

本地验收：19项服务端测试、8项DOM测试，以及真实Chrome中的登录、全部账号/客户浏览、资料与聊天关系状态、消息/译文查看、JSON下载、账号切换、手机布局和退出。测试使用独立 SAMPLE 数据库，测试容器结束后清理；未连接线上数据库。

1.6.2新增 Gemini TTS 热配置与 WAV 音频返回；设置 `ai.ttsProvider`、`ai.ttsModel`、`ai.ttsVoice` 和 `ai.ttsStyle` 后，插件下一次生成语音即可读取新配置。

1.6.1整理客户管理折叠分区，新增可拖动、可关闭的客户快捷悬浮球及 `customer.floatingEnabled` 热配置；位置仅保存本机，快捷操作绑定当前聊天客户。更新插件后需重新加载并刷新页面；使用新增热配置字段需先升级Docker代码并重建镜像，不更改已有数据卷。

1.6.0新增标签检索/用量/改名改色、独立客户资料结果列表、远程备份全库搜索和会话内筛选。完整字段、默认值、作用范围、提示词范例见 [HOT_CONFIG.md](HOT_CONFIG.md)，全量模板在 `config/runtime.example.json`。当前 `config/runtime.json` 已填入默认业务配置；需要保留账号自定义的区或字段可删除对应覆盖。

项目目录：/Users/macbock/Downloads/ShardX/liaoyi-ai-assistant-docker。
插件目录：/Users/macbock/Downloads/ShardX/shardx-web-assistant-local。

## 部署

1. 把整个 Docker 目录放到服务器。复制 .env.example 为 .env，自行填写 CACHE_API_TOKEN（至少24字符）。本轮没有创建部署密钥或实际 .env。
2. config/runtime.json 已提供一套默认业务配置，首次部署可直接使用；如需恢复账号自定义设置，删除对应区或字段即可。新克隆没有该文件时，复制 config/runtime.example.json 为 config/runtime.json。
3. 在 Docker 目录执行 docker compose up -d --build。沿用原来的 liaoyi-cache-data 数据卷及 /data/cache.db；新增永久资料表，不改旧缓存表。
4. 远程访问使用 HTTPS 反向代理；插件本机测试允许 http://127.0.0.1:8787。公网部署按环境限制8787入站，不能只依赖浏览器页面来源做鉴权。
5. Chrome 扩展页手动重新加载本地插件并刷新 WhatsApp，本地 Docker 插件页面与后台应显示 `1.7.28`；Docker 服务 `/health` 应返回版本 `1.6.31`。在“客户管理 → 远程存储与同步”填写服务源地址和接口访问令牌并启用；管理后台可使用独立的 `BACKUP_ADMIN_TOKEN`。首次部署或升级服务端代码时重建镜像；之后仅改 `runtime.json` 或模型字段无需重启，`.env` 中的代理/密钥变化需重新创建容器。

每个部署/令牌对应一个可信工作空间，WORKSPACE_ID 在服务器环境中固定，默认 default；同一凭证可访问该空间内的各账号。不是按浏览器自报 namespace 做多租户授权。不同团队需独立部署/凭证/数据卷。不要随意改 WORKSPACE_ID，否则原资料暂不可见。令牌更换不会改服务端资料归属，但客户端需重新填写。

## 资料恢复与历史迁移

- 新浏览器安装相同插件，填写同一服务地址/令牌，登录同一个 WhatsApp 账号后自动读取资料。客户绑定稳定 JID，不按姓名合并。手机号地址统一为 @c.us 并去除设备号；PN/LID不同地址不做猜测合并。
- 首次连接只拉取，空浏览器不会覆盖远端。旧版按姓名保存的资料不会自动上传；打开目标会话，在折叠的远程设置中选择旧资料，再点击绑定迁移。确认所选资料对应当前客户后操作。
- 备注、阶段、意向、来源、重点客户及颜色标签独立永久保存。离线改动写入扩展本地队列，下次在线/页面15秒轮询时重试；扩展缓存尚未成功落盘会明确提示。
- 同字段冲突保留本地待上传值和远端版本，页面提供“冲突使用远端/冲突保留本地”；选择作用于当前账号全部待处理冲突。不同字段可自动合并。
- 读取不到真实会话或账号时暂停绑定，不会创建 wa-wordmark 客户。左侧列表优先使用原生 JID；无JID时只允许原生集合中唯一对应的联系人，重名时不冒险显示他人资料。
- 聊天正文使用独立的 chat_messages/chat_conversations 永久表，以 workspace、账号JID、会话JID、原生消息ID去重，不进入客户资料或翻译 TTL 缓存。清理翻译缓存不会删除聊天备份。

## 聊天备份与跨浏览器读取

在“聊天数据 → 备份设置与采集”点击“备份当前会话”；或开启“自动备份已打开会话”。新安装默认允许上传并开启自动采集；已有账号的显式关闭设置继续保留。自动备份独立每秒检查间隔，默认5秒，最小可配置5秒，不依赖15秒配置同步；浏览器后台节流、网络与进行中请求可能延后执行。只有当前会话已加载且有原生消息ID的消息会入队；不抓取未加载历史，不下载附件文件，不向 WhatsApp 回放或发送任何备份。

本地先落盘离线队列（最多2000条、4MiB），成功确认后出队；worker重新加载后继续。每批1–100条，每次最多上传5批，其余由后续同步继续。超过队列容量时本次采集不入队并显示错误。服务端 backup.enabled=false 时拒绝上传并保留客户端队列，恢复后继续；此开关不会删除已备份数据，也不禁用读取。

新浏览器连接同一服务并登录同一账号，点击“读取远程会话 → 查看所选备份”，每页100条，可继续加载。TXT/JSON导出使用已读取的备份快照与当前字段筛选，不代表完整历史。旧快照不会覆盖更新的采集记录；撤回状态保留，未变化消息重采集不会清除已有译文。

### 按登录账号查找客户并导出

1. 连接同一 Docker 服务后，打开“聊天数据 → 远程聊天资料库”，顶部显示“所属登录账号”。当前查询只包含这个账号的备份，切换登录账号后清除原账号的查询结果。
2. 在“查找客户或消息”输入姓名、手机号（支持带 +、空格、括号）、客户 JID、标签或关键词，点击“搜索 / 刷新会话”；留空可列出当前账号的已备份客户。结果显示客户名、号码/JID、消息数。`数字@c.us` 可显示为号码；`数字@lid` 是隐私标识，不能当成手机号，也不猜测合并。
3. 选择客户后点击“查看 / 搜索所选会话”，每页100条；“读取全部匹配消息”自动翻页，单次最多50,000条，超过时继续“加载更多消息”。关键词留空、收发方向选全部，才读取该客户全部已备份消息。
4. 展开“导出设置”勾选所需字段，再在“提取结果”点击“导出 TXT”或“导出 JSON”。勾选“会话信息”会把客户 JID 和所属登录账号（JSON 的 `contact.account` 与 `ownerAccountId`）写入文件；未勾选时文件不附带这些归属字段。导出只包含已读取且通过当前筛选的内容。

### 选择上传哪些内容

“聊天数据 → 备份设置与采集”可选择正文、发送人、时间、引用、操作人/状态、输入原文、译文、AI 分析/回复建议、附件链接；这些内容默认开启，自动备份默认开启。登录账号、客户会话 ID、消息 ID、方向和撤回标识是归属/去重的必要元数据，始终保存。

备份选择决定上传内容，导出选择决定下载内容。更改选择不批量删除历史备份；未备份的字段不能在导出时补回。新选择会在入队和上传时过滤，Docker 接收时再次执行账号设置；服务器在 `runtime.json` 明确指定的字段仍有最高优先级。

当前实际 `runtime.json` 的 `backup` 区保留空对象，导出 `fields/direction/includeRevoked` 也未强制指定，因此继承默认值并允许界面按账号保存选择。调整前配置保存为 `config/runtime.local.json`，该文件不被服务加载。全量 `runtime.example.json` 用于管理端参考，直接复制会把其中的选择项设为服务端只读覆盖。

本次新增字段需要将更新的服务端目录部署后执行一次 `docker compose up -d --build`，并重新加载浏览器扩展、刷新 WhatsApp；不需要删除或重建数据卷。

## Docker 热配置

项目目录以可写方式挂载到容器配置目录，8787系统配置页和编辑器原子保存替换 `config/runtime.json` 后都可被重新读取。每次 API 请求重新核对 runtime.json；页面15秒轮询应用业务配置。无效 JSON、字段类型/语言校验失败会保留上次有效版本，接口 stale=true。无效 CSS selector 不会应用到页面，会提示修正。

优先级：插件默认值 < 已同步的账号业务配置 < runtime.json 中明确指定的字段。删除服务端字段即可恢复账号自定义。`runtime.json` 支持 `_comments` 中文说明，不返回客户端、不形成受管配置；只改注释不改变业务版本。八个默认/兜底模型及.env中的 `CACHE_DEFAULT_TTL_DAYS`（1–365天）、`CACHE_MAX_ENTRIES_PER_NAMESPACE`（1000–1000000）无需重启，下一相关请求读取；缓存TTL不追溯改旧条目，容量下次写入对应命名空间时生效，仅裁剪可过期缓存。

`.env` 中 `PUBLISH_ADDRESS`、`WORKSPACE_ID`、`CACHE_API_TOKEN`、`BACKUP_ADMIN_TOKEN`、环境API Key/URL更改后需`docker compose up -d --force-recreate`；Key/URL也可放在secrets热更新。`PORT=8787`、`DB_PATH=/data/cache.db` 是当前Dockerfile固定值，单独在.env改这两个字段无效。修改内部端口需同步修改Dockerfile、Compose映射和健康检查；数据库路径须位于永久卷内，变更路径或工作空间不会迁移旧数据。配置文件路径、卷映射、健康检查、重启策略同样需重新创建容器。详见 [中文配置说明](config/runtime.example.zh-CN.md)。

热配置发生错误时，JSON的 `/v1/config.stale` 与.env的 `/v1/service/status.runtimeEnv.stale` 分别显示状态，均保留进程中上次有效值；首次无有效值时采用默认值。`service/status.cachePolicy` 显示当前缓存参数，不返回密钥。.env模型字段只支持单行字面值，不进行 `${变量}` 展开；JSON模型字段优先于.env，按实际希望选择配置入口。

业务区：

- customer：showTags、showNote、showStage、showIntent、showSource、showStats、showImportant、floatingEnabled（客户快捷悬浮球，与session悬浮工具独立；位置仅保存本机）。
- translation：autoIncoming、translateOnSend、incomingSource、incomingTarget、outgoingSource、outgoingTarget、cacheEnabled、cacheTtlDays、floatingShowTime、floatingTimeZone、floatingFontSize、floatingPosition、conversations（键使用 wa:<JID>）。悬浮时间默认显示在 WhatsApp 当前聊天顶部右侧操作区，默认字号20px，可配置10–32px；拖动偏移保存在浏览器本地，不随 Docker 配置同步。
- translationService：provider（google/gemini/groq/zhipu）、fallbackOrder、geminiModel、groqModel、zhipuModel。默认使用智谱；失败后依次使用 Groq、Google、Gemini 兜底。Google免费接口非有SLA的正式云服务。
- ai：apiFormat、provider、model、voiceModel、fallbackModel、fallbackVoiceModel、thinkingMode、maxOutputTokens、temperature、sourceLanguage、targetLanguage、outgoingTargetLanguage、inputTranslationMode、inputPrimaryLanguage、inputSecondaryLanguage、inputTertiaryLanguage、inputQuaternaryLanguage、inputSelector、outgoingSelector、voiceSelector、rolePrompt、prompt、replyPrompt、translationPrompt、understandingPrompt、composerPrompt、voicePrompt、contextMessageCount、samples、cacheEnabled、cacheTtlDays、remoteCacheEnabled、voiceEnabled、showMessageButtons、autoTranslateIncoming、autoTranslateOutgoing。沿用插件现有表单/样本格式；apiFormat使用gemini、openai-chat或openai-responses。
- session：floatingEnabled、floatingIncludeSessionInfo、direction（all/incoming/outgoing）、includeRevoked、fields（正文 text、发送人 sender、时间 time、引用 quote、状态 status、会话 session、原文 original、译文 translations、语境 context、回复 reply、附件 attachments）。
- backup：enabled、autoBackup、intervalSeconds（5–3600）、batchSize（1–100）、includeText、includeSender、includeTime、includeQuote、includeStatus、includeOriginal、includeTranslations、includeAiResults、includeAttachments。
- secrets：GEMINI_API_KEY、OPENAI_API_KEY、GROQ_API_KEY、ZHIPU_API_KEY、GOOGLE_TRANSLATE_API_KEY、GOOGLE_CLOUD_TTS_API_KEY，以及 GEMINI_API_BASE_URL、OPENAI_CHAT_URL、OPENAI_RESPONSES_URL、OPENAI_TRANSCRIPTIONS_URL、OPENAI_MODELS_URL、GOOGLE_CLOUD_TTS_BASE_URL、GROQ_API_BASE_URL、ZHIPU_API_BASE_URL。`GOOGLE_TRANSLATE_API_KEY` 用于普通翻译的 Cloud Translation v2；`GOOGLE_CLOUD_TTS_API_KEY` 仅用于语音合成。只存服务器文件，优先于启动环境变量，支持下一请求热更新；字段缺省表示继承，空字符串明确清空。不要把真实密钥写入业务区或提交配置文件。

服务地址/访问令牌只在扩展本地；API Key不回传。远程模式下本地API Key输入框禁用，AI/普通翻译请求走Docker代理。纯本地模式仍保留旧接口配置。runtime.json已被.gitignore及Docker构建上下文排除。

例如仅热修改角色和回复提示词，在现有 runtime.json 的 ai 区合并以下字段；不要覆盖其他配置区或 secrets：

```json
{
  "ai": {
    "rolePrompt": "你是客服助手，依据已知资料回答，不虚构事实。",
    "replyPrompt": "给出三条适合当前对话的回复建议，使用 {{targetLanguage}}。"
  }
}
```

五类任务提示词均支持 `{{sourceLanguage}}`、`{{targetLanguage}}`（以任务实际传入的语言为准，未传为auto）。translationPrompt 和 voicePrompt 应保留插件默认的“规范原文 / 精准翻译 / 语境解析”三段输出约定；understandingPrompt 输出简短理解分析；replyPrompt 保留三条回复建议的结构约定；composerPrompt 只返回译文。角色与任务提示词由服务端在执行时组合并覆盖浏览器旧版本。已有消息结果不会自动重算，点击重新翻译才生成新结果；新请求使用新版本缓存键。

## API（除 /health 外均需 Bearer Token）

- POST /v1/sync/pull：{accountId,since:0}；返回 records/cursor/hasMore。分页每页500条。
- POST /v1/sync/push：{accountId,changes:[{key,baseRevision,value,deleted:false}]}；每批100条；results中的conflict/current保留冲突，不覆盖。key为contact:<JID>、tag:<id>、settings:customer/translation/translationService/ai。
- POST /v1/config：{accountId}；返回非敏感config/version/stale/configured。不含API Key。
- POST /v1/translate：{accountId,text,source,target}；返回{text}。默认智谱，失败依次尝试Groq、Google、Gemini；失败不回传原文冒充译文。
- POST /v1/chats/backup：{accountId,chatId,name,capturedAt,messages:[{id,direction,text,...}]}；每批1–100条，capturedAt为毫秒时间戳，返回written；关闭备份返回409。
- POST /v1/chats/list：{accountId,after:"",query:""}；返回chats/total/cursor/hasMore，每页100个会话。关键词搜索当前账号全库，不限于第一页。
- POST /v1/chats/messages：{accountId,chatId,after:0,query:"",direction:"all"}；返回messages/total/cursor/hasMore，每页100条；改变关键词/方向时重置游标。
- POST /v1/ai/generate、/v1/ai/audio：兼容原参数，可追加accountId、task（reply/translation/understanding/composer/voice）、taskPrompt、rolePrompt、contextPrompt、taskContext。服务端有配置时优先使用远程提示词；旧客户端未传task时保留原prompt行为。
- 原 /v1/ai/*、/v1/cache/* 接口保留。清理翻译缓存不会删除客户表，客户没有TTL。删除使用永久墓碑，避免离线客户端复活旧数据。

## 验证与数据维护

测试均使用虚构客户和明确的 test-only 字符串，不是生产凭证。Docker内执行 node --test tests/integration.test.js（测试和插件源码需只读挂载）；覆盖双客户端、账号/空间隔离、冲突、离线重启、数据库重开、热配置、密钥不回传和真实HTTP兼容。

备份需覆盖 SQLite 数据卷和服务端配置。数据库使用WAL；运行中请用SQLite在线备份，不要只复制cache.db而漏掉未合并的WAL。docker compose down 保留卷，down -v 会删除永久资料。本轮不替你执行服务器部署、修改生产凭证或上传历史客户。

## 1.6.13 / 插件1.7.18默认项

远程同步偏好默认启用，仍需填写服务地址/令牌并授权；AI本地与共享缓存默认开启。`ai.contextMessageCount="all"` 表示当前会话已加载的全部历史，不自动加载WhatsApp未显示消息，仍受上游容量限制；兼容整数0–100。

本轮整理rolePrompt与replyPrompt，保留中西医疗沟通风格，并以JSON三项suggestions对齐插件回复解析。先前完整配置已留存 `config/runtime.repair-defaults-g86x2j14.json`，该文件不被服务加载。

插件升级后自动清理一次AI请求缓存：本地在首次读取AI配置或执行请求时清理；共享部分在成功连接并识别账号后清理该账号的命名空间。清理失败保留待办，下次重试；成功标记持久化，不在每次启动重复清除。不会清除客户资料、聊天备份、离线备份队列和已保存的消息译文。

升级服务代码并 `docker compose up -d --build`，再重新加载扩展并刷新页面；all字段需要新服务校验器和新客户端归一化/提取逻辑，不能只修改旧版JSON。

## 大数据与换服务器

数据查询与备份恢复步骤见 [DATA-MIGRATION.md](DATA-MIGRATION.md)。使用在线快照工具导出数据，目标新卷恢复后再启动，保留原 WORKSPACE_ID 与配置。

## 多套Docker部署（1.6.34）

A、B服务均部署同一份服务端代码，分别配置自己的.env、runtime.json、Compose项目和数据卷；不要复用数据卷。插件只加载一份，普通翻译与AI填写A地址/令牌，客户资料与聊天同步填写B地址/令牌。两项缓存分别跟随普通翻译与AI服务，不走客户同步服务。运行本地8999包时默认监听所有网卡，填写本机实际IP；远程包可继续使用127.0.0.1:8787配合原HTTPS反向代理。


## 数据库快照（1.6.48压缩去重与自动清理）

默认启动、首次聊天上传后及每60分钟创建可完整恢复的时间点快照；256KiB块gzip压缩去重，数据完全相同的恢复点复用。1.6.48起默认每6小时清理冗余恢复点及无人引用满24小时的共享块；保留近24小时全部、近30天每日、更早每月恢复点，包含唯一业务记录的快照额外保留。宿主机默认 `/app/ws-ai-docker/snapshots`，容器 `/snapshots`；通过 `.env` 的SNAPSHOT_DATA_DIR改宿主机位置。BACKUP_SNAPSHOT_ENABLED和BACKUP_SNAPSHOT_INTERVAL_MINUTES控制开启和间隔；BACKUP_SNAPSHOT_CLEANUP_ENABLED、BACKUP_SNAPSHOT_CLEANUP_INTERVAL_HOURS、BACKUP_SNAPSHOT_KEEP_HOURS和BACKUP_SNAPSHOT_KEEP_DAYS控制清理，修改需重建容器。旧.env保留不覆盖，新选项默认生效。后台“系统配置 → 聊天数据快照”显示状态并支持立即创建。事件日志 `/snapshots/events/backup-events.jsonl`不含正文或密钥；日志轮转不会清除快照。监控磁盘并另存异机。详见DATA-MIGRATION.md的自动快照与封号前数据保全章节。

1.6.45起新快照只有完整块索引，压缩数据在同级objects共享目录。下载整个快照目录树需包含objects；单个时间点可用data-transfer.mjs portable导出独立全量包后下载。旧版全量快照继续读取，可用compact逐份校验转换。格式转换只移除可重建且校验一致的重复全库；另行定时清理只处理通过完整校验和数据覆盖核对的冗余时间点，不删除唯一业务记录。新版恢复工具支持旧格式；旧工具不识别新格式，回滚服务时保留新版恢复工具。详见DATA-MIGRATION.md。
