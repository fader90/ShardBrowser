# niuniu AI 助手 Docker 服务

当前统一版 **1.6.49**。封号前聊天备份按规范化完整手机号精确检索，并由插件在当前对话窗口只读呈现。只保留一份服务ZIP，本地和远程通过`.env`设置监听地址、端口与三套连接。详细中文示例见`.env.example`及`DEPLOYMENT.md`。

当前发布：Docker **1.6.49**、Chrome 插件 **1.7.75**。`GET /health` 返回 `service: "niuniu-gateway"` 和 `version: "1.6.49"`。

## 1.6.49 历史聊天首屏合并读取

`POST /v1/chats/lookup` 可选传 `includeMessages:true`、当前 `accountId` 和 `preferredChatId`，在一次只读事务中返回匹配来源与选中历史账号最新100条备份。旧请求响应不变，后续分页继续使用 `/v1/chats/messages`；插件1.7.84在旧服务上自动使用两次读取。所有读取仍需原访问令牌和工作空间，保持已有聊天上传与快照策略。

## 1.6.48 快照去重与定时清理

数据库无变化时复用已验证恢复点，避免每小时重复索引。默认每6小时清理，保留近24小时全部、近30天每日、更早每月恢复点；删除前逐份完整校验、逐条核对业务数据，含唯一记录的快照额外保留。主数据库不参与清理。老全量快照验证后可转为压缩共享块；无人引用且满24小时的数据块才回收。后台显示规则、清理数量和回收字节。详细配置、恢复边界见 `.env.example` 和 `DATA-MIGRATION.md`。

## 1.6.31 SOCKS5 代理关闭立即保存

系统配置页的 SOCKS5 开关现在在切换时立即保存：关闭会写入空值覆盖启动环境中的 `SOCKS5_PROXY`，开启时需填写代理地址。即使 `.env` 中仍有代理地址，关闭后后续上游请求也会直连。

## 1.6.30 本地局域网服务与密钥配置

本地 Docker 包默认绑定 `10.0.0.10:8999`，配套本地插件使用相同地址。系统配置页的“服务端密钥与上游地址”区域默认收起；展开后可管理 SOCKS5 开关和地址。首次部署的 `SOCKS5_PROXY` 为空，代理默认关闭。

## 1.6.29 Docker 文件权限修复

修复本地解压或复制服务包后，容器以 UID 1000 启动时无法读取 `/app/server.js` 的问题。服务 ZIP 显式写入可读文件权限；Docker 镜像构建时也会统一设置 `/app` 目录和文件权限。升级时使用 `docker compose up -d --build --force-recreate` 重建并替换旧容器。

## 1.6.28 代理开关在两种配置模式下均可见

修复 SOCKS5 开关曾被放入默认隐藏的“配置文件”标签页、在默认“显式配置”模式中不可见的问题。密钥与上游地址区域现为系统配置页的共用区域，位于配置模式切换下方；代理开关与地址排在该区域最前。

## 1.6.27 SOCKS5 代理独立启停

系统配置密钥区新增“启用 SOCKS5 代理”开关，状态会反映服务器覆盖值或启动环境变量。关闭时通过空值覆盖 `.env`，让后续上游请求直连；“恢复启动环境设置”可撤销覆盖。启用时可保留已有地址或填写新的 SOCKS5 地址，管理台不会回显现有代理凭据。

## 1.6.26 聊天记录定位与快速跳转

打开聊天记录时会重新读取最新消息，并在面板显示后定位到底部。新增向上/向下10、20、30条消息快捷跳转；向上跳出已加载范围时自动读取更早页面。原有跳到最早/最新消息按钮保留，消息刷新及窄屏显示经过验证。

## 1.6.25 备份默认值回显修复

修复 `backup: {}` 时管理台备份开关全部显示关闭的问题：展示默认值统一使用上传接口的备份策略，允许上传、自动备份和上传字段默认开启，采集间隔 5 秒、每批 50 条。仅展示缺省值不会改写配置或接管账号设置；明确设置为关闭的选项继续保留。

## 1.6.24 默认配置与输入滚动行为

服务端默认配置与指定的完整业务对象一致：智谱主翻译，失败后按 Groq、Google、Gemini 兜底；模型、墨西哥时区、语音、提示词及选择器均使用对应默认值。生产配置文件会保留已有值，升级时需合并需要采用的新默认项。

插件输入区首次显示时滚到最新消息一次；输入区保持打开后允许向上浏览历史，不会被逐字输入或后续页面扫描拉回底部。发送仅等待发送方向正译，不等待回译校验。

## 1.6.23 请求耗时关联与输入校验提速

普通翻译响应包含 requestId 及配置准备、翻译处理、服务端总耗时。客户端控制台按相同编号记录总耗时；与服务端日志关联后分析网络开销。插件1.7.27输入校验使用普通翻译，发送只等待发送方向正译，复用已完成或进行中的正译，不等待回译。

## 1.6.21 普通翻译提速与耗时观测

Docker 模式使用插件最近同步的热配置版本标记，避免每条翻译先额外访问 `/v1/config`；独立 Docker 连接的版本查询按连接短时合并。翻译上游继续并行处理不同用户请求。日志新增 `translation_provider_succeeded`、`translation_request_complete` 和对应失败事件，包含各上游及请求总耗时、语言和字符数，不包含消息正文、密钥或代理凭据。

## 1.6.20 聊天顶部悬浮时间与热更新字号

本版本核对并固定全部热更新边界：`runtime.json` 业务字段、模型/缓存 `.env` 字段以及服务端 `secrets` 均按同一白名单校验、原子保存、下一相关请求生效；无效配置保留上一份有效快照。显式配置与配置文件两种管理方式共用服务端校验，未写入的 `session`/`backup` 字段继续继承账号设置，不会被默认值覆盖。

## 1.6.18 管理台验证码与防护

管理台从镜像内 runtime-defaults.json 读取完整缺省值，语言、TTS、CSS选择器和提示词不再因为缺少文件覆盖而显示空白。界面显示缺省值不等于已保存；“补齐缺失默认值并保存”保留已有自定义字段并写入缺失值。模型仍跟随 .env，并在下拉显示实际继承的模型ID。

配置加载失败会独立显示文件不存在、读取权限、JSON格式或字段校验错误；此时禁止一键补齐覆盖无法读取的旧文件。服务器可执行 `docker compose exec liaoyi-cache node scripts/check-config.mjs` 查看脱敏权限/格式诊断。

普通翻译增加中西双向测试按钮，测试使用已保存配置。默认主服务为智谱，失败后依次使用 Groq、Google、Gemini。Google 配置 `GOOGLE_TRANSLATE_API_KEY` 后使用官方 Cloud Translation v2；未配置时使用免费兼容接口。翻译日志不记录聊天正文、密钥或代理凭据。

已有服务升级保留 `.env`、`config/runtime.json`、`WORKSPACE_ID` 和 `DATA_DIR`。旧版命名卷先按 [部署说明](DEPLOYMENT.md) 迁移并校验，再执行 `docker compose build --pull=false` 和 `docker compose up -d --force-recreate`。详细步骤见 [配置与翻译修复说明](CONFIG_TRANSLATION_FIX.md)。

## 1.6.14 Docker SOCKS5 上游代理

- Docker 服务通过 `SOCKS5_PROXY` 代理 Google、Gemini、OpenAI、Groq 和 Google Cloud TTS 的上游请求；智谱翻译（含兜底）和模型列表固定直连，包括自定义 `ZHIPU_API_BASE_URL`。格式为 `socks5://host:port`，认证时使用 URL 编码的 `socks5://user:password@host:port`。
- 可在 `.env` 中设置 `SOCKS5_PROXY`，也可在 `config/runtime.json` 的 `secrets.SOCKS5_PROXY` 中热更新。配置值只保存在服务端；`POST /v1/service/status` 仅显示是否配置及格式是否有效。
- `.env` 变化需要 `docker compose up -d --force-recreate`；`runtime.json.secrets` 变化下一次上游请求生效。更新代码与依赖先执行 `docker compose build --pull=false`，再执行 `docker compose up -d --force-recreate`，保留原 `.env`、`runtime.json` 和 `DATA_DIR`。

## 1.6.13 8787 直接修改热配置

8787 新增“系统配置”页面。页面提供“显式配置”和“配置文件”两种入口：显式配置用开关、下拉框、数字输入和提示词输入调整常用业务字段，只提交实际改动的字段；配置文件模式可直接编辑完整 `runtime.json` 业务区，适合批量调整或设置表单未展示的字段。两种入口共用服务端字段、类型和范围校验，并以原子方式替换配置文件；保存后下一次相关请求生效，不需要重启。业务 JSON 不回显 `_comments` 或 `secrets`；页面底部另有密钥与上游地址的只写管理区，只显示配置状态，不回显已有值。访问令牌、端口、数据库路径、工作空间、Compose/Dockerfile 参数仍不在页面修改。

首次使用需让 Compose 的项目目录以可写方式挂载（当前 `docker-compose.yml` 已移除 `:ro`）。如果 Linux 服务器使用非 UID 1000 的部署用户，确保项目目录和 `config/runtime.json` 对容器运行用户可写；保存失败会在页面显示原因，不会覆盖旧文件。升级时保留 `.env`、`runtime.json` 和 `DATA_DIR`。

## 1.6.13 自动备份与查看端更新

配合插件1.7.19，默认聊天采集间隔统一为5秒，客户资料保存约200ms触发同步，进行中产生的新保存会补跑；聊天先入持久化队列，离线首次采集不再等待配置网络请求。已加载消息分批上传，批次间校验账号和会话。8787新增可关闭的5秒更新检查，保留客户、分页和阅读状态，筛选草稿与导出快照不被覆盖。

这些能力覆盖“已保存资料 + 已打开会话的已加载消息”，不等同全历史或附件本体备份；也不是浏览器关闭后的常驻采集。远端版本与本地测速、运行条件及尚未覆盖项见 [自动备份完整检查](REALTIME_BACKUP_AUDIT.md)。已有自定义间隔不会被默认值覆盖。

## 1.6.11 客户资料完整性补齐

目录增加当前客户已选标签与实际色标，更新时间取资料与聊天较新值。详情补上最近联系、插件记录消息数、Docker实际备份条数、插件资料更新时间、资料同步版本及8项客户显示设置。资料导出新增统计/时间与显示设置选择，TXT保留标签颜色、排序、选中状态；取消身份导出时标签归属和文件名也不会附带客户标识。完整字段对照与数据范围见 [客户资料完整性检查](CUSTOMER_DATA_AUDIT.md)。

配合插件1.7.17，已绑定客户的自动联系统计变化会进入原有持久化同步队列。插件消息数与Docker备份条数分别显示，未保存的值明确标记“未保存”，不会把缺失值伪装为0。升级需重建服务并重新加载扩展、刷新WhatsApp，保留原配置和数据卷。

## 1.6.10 联系人备注显示

客户目录直接显示“联系人备注”，不再需要打开详情才能查看。客户详情和资料导出的字段名称统一为“联系人备注”。未填写或未同步客户资料时显示对应状态，备注不会因插件联系人列表的显示开关而在管理台中被隐藏。

## 1.6.9 客户独立标签备份

配合插件1.7.16，客户的标签库和资料通过原同步队列保存到Docker。管理台展示当前客户已选标签及独立标签库（包括未勾选项），资料导出保留标签名称、颜色、顺序和归属。标签不在客户间共享，服务器拒绝把已有独立标签移到另一个客户；资料读取和标签搜索忽略其他客户的标签引用。旧版未标归属的标签兼容已有绑定，升级插件后自动按原绑定复制为客户独立标签。

升级保留原配置和数据卷，执行 `docker compose up -d --build`，然后重新加载插件并刷新WhatsApp。默认业务配置无新增必填项。

## 1.6.8 客户资料中心流程修复

后台改为真正的“客户资料 / 聊天记录 / 数据导出”三个视图。左侧固定登录账号，客户资料页用完整目录展示阶段、意向、资料关联状态与消息数量，点击客户打开详情。返回列表、切换视图或刷新数据均保留当前账号与客户；刷新保留搜索和方向筛选。

客户资料通过独立只读接口 `/admin/api/customer` 读取，不依赖聊天请求成功。导出页区分客户资料与聊天记录，字段可选；仅有资料的客户也能下载资料 JSON / TXT。账号、客户、消息读取失败可就地重试。统计分开显示已同步资料数和已备份会话数。

升级时执行 `docker compose up -d --build`，保留原 `.env`、`config/runtime.json`、工作空间和数据卷。`/health` 返回版本 `1.6.8`，后台刷新后生效。

## 1.6.7 默认配置调整

实际运行文件和示例均已将 `ai.contextMessageCount` 改为`"all"`，开启本地及共享AI缓存；插件1.7.19默认勾选远程同步，并在地址/令牌配置完成后连接。角色/回复提示词已整理，回复输出三项`suggestions` JSON，以匹配插件解析。

本轮新增all类型需先执行一次 `docker compose up -d --build`，并重新加载扩展/刷新WhatsApp；之后提示词与缓存开关继续支持热更新。插件升级会清理一次本地AI请求缓存；识别连接账号后清理一次账号级Docker共享缓存。历史客户/聊天与已保存消息译文保留。完整说明见插件README新增版本章节。

当前服务版本：1.6.31。服务器端可视化客户资料与聊天备份管理台。

## 中文配置与热更新

`.env.example`、`docker-compose.yml`、`Dockerfile` 已加中文注释；`config/runtime.json` 与完整示例通过合法JSON的 `_comments` 字典提供131条参数说明。完整生效边界见 [中文配置说明](config/runtime.example.zh-CN.md)。仅改注释不会改变业务版本、不会下发客户端。首次使用新注释结构需随本轮代码重新构建一次镜像。

本轮新增：缓存默认TTL和容量从 `.env` 按相关请求热加载；Groq/智谱上游基础地址可通过 `runtime.json.secrets` 热修改。保留原有业务配置、Key及URL的热覆盖能力。`POST /v1/service/status` 的 `cachePolicy` 可查看实际缓存参数，`runtimeEnv.stale` 表示.env热加载是否失败；无效修改继续使用上一份有效值。

## 服务器端备份管理台

部署后直接访问 **`https://你的服务域名/admin/`**，也可打开服务首页自动跳转；本机测试使用 `http://127.0.0.1:8787/admin/`。不需要登录 WhatsApp 或安装插件即可管理当前工作空间下所有账号的已备份数据。

- **左侧账号与功能导航**。选择登录账号，再进入客户资料、聊天记录或数据导出；当前账号在各视图持续显示。
- **客户资料页**。完整目录展示姓名、号码、阶段、意向、关联状态与消息数。点击客户打开独立资料详情；可按姓名、号码、标签、备注和聊天内容检索。
- **聊天记录页**。列表与阅读区分开，正文、原文和译文直接可见，引用、AI 结果和附件按需展开；支持关键词与收发方向筛选。
- **对应核对**。客户资料和聊天按“工作空间 + 登录账号 JID + 客户会话 JID”三项严格关联。同一个 JID 跨账号资料相互独立，同名不作为关联条件。管理台分别标记已对应、仅有资料、仅有聊天、已删除资料保留历史聊天或名称不同；两边名称不同也仍只在同账号同 JID 时视为对应。
- **数据导出页**。分别选择客户资料字段与消息字段，下载 TXT / JSON。资料导出不依赖聊天备份；聊天默认自动读取全部匹配结果，最多50,000条。账号、客户及消息 ID 可单独勾选。

登录使用 `.env` 的 `BACKUP_ADMIN_TOKEN`；留空时使用原 `CACHE_API_TOKEN`，不需要额外配置。单独设置 `BACKUP_ADMIN_TOKEN`（至少24字符）后，插件令牌不再能登录管理台。令牌只保存在当前浏览器会话的 `sessionStorage`，刷新会话内页面自动恢复，点击退出管理台后清除。

首次增加管理台需在服务器执行 `docker compose up -d --build`，沿用原数据卷，已有备份直接可见。反向代理需转发 `/admin/` 及 `/admin/api/` 到同一个8787服务；已有代理若只转发 `/v1/`，需补上管理台路径。详情见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 1.6.1 客户快捷工具

插件客户管理改为当前客户摘要与折叠分区，已保存客户默认收起；新增支持标签、阶段、重点标记的可拖动悬浮球。`customer.floatingEnabled`（默认true）支持Docker热覆盖，受管时本地只读；拖动位置仅保存在当前浏览器，与聊天导出悬浮工具独立。新增字段需升级服务端代码并重建镜像，之后修改runtime.json无需重启；不覆盖实际配置、密钥或已有资料。入口与步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 1.6.0 ShardX 集成

新增远程备份全库搜索（客户/号码/标签/正文/原文/译文）、会话内关键词与收发方向筛选、总数和匹配摘要。客户端提供客户结果列表及标签改名改色。热配置拒绝未知字段，完整参数/默认值及提示词用法见 [HOT_CONFIG.md](HOT_CONFIG.md) 和 [config/runtime.example.json](config/runtime.example.json)；现有 `runtime.json` 已包含一套可直接使用的默认业务配置。

已增加永久客户资料/标签、按账号JID隔离、离线队列与revision冲突处理、普通翻译代理，以及客户/翻译/AI/聊天导出/备份配置热更新。聊天记录使用独立 SQLite 永久表，支持去重上传、分页读取和跨浏览器查看；新安装默认自动备份开启，已有账号的显式关闭设置继续保留。角色、回复、翻译、理解、输入框和语音任务提示词支持下一请求热覆盖。普通翻译默认使用智谱；兜底顺序为Groq、Google、Gemini。Google在配置 `GOOGLE_TRANSLATE_API_KEY` 后使用官方 Cloud Translation v2，未配置时使用免费接口。完整部署与迁移步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)；下文原AI/缓存使用方式继续兼容。

为聊译 AI 助手 Chrome 扩展提供服务端 AI Key 代理和跨浏览器共享缓存，使用 Node.js、SQLite 和 Bearer Token 鉴权，可直接通过 Docker Compose 部署。Docker 模式下文本、语音和兜底模型由服务端 `.env` 统一控制，保存模型字段后自动热加载，无需重启容器。

## 启动

```bash
cp .env.example .env
```

编辑 `.env`，设置访问令牌，并填写实际使用的 AI Key：

```dotenv
CACHE_API_TOKEN=replace-with-a-long-random-token
GEMINI_API_KEY=
OPENAI_API_KEY=
GEMINI_DEFAULT_TEXT_MODEL=gemini-3.1-flash-lite
GEMINI_DEFAULT_VOICE_MODEL=gemini-3.1-flash-lite
OPENAI_DEFAULT_TEXT_MODEL=gpt-5.6-luna
OPENAI_DEFAULT_VOICE_MODEL=gpt-transcribe
GEMINI_FALLBACK_TEXT_MODEL=gemini-2.5-flash-lite
GEMINI_FALLBACK_VOICE_MODEL=gemini-2.5-flash-lite
OPENAI_FALLBACK_TEXT_MODEL=gpt-4.1-mini
OPENAI_FALLBACK_VOICE_MODEL=whisper-1
CACHE_DEFAULT_TTL_DAYS=15
CACHE_MAX_ENTRIES_PER_NAMESPACE=100000
```

`.env` 中八个默认/兜底模型和两个缓存参数支持热更新。修改模型在下一状态/AI请求读取；缓存TTL和容量在下一次缓存写入应用。Compose以可写方式挂载项目目录，管理台和编辑器的原子替换都能生效。`runtime.json.ai` 明确指定的模型优先于.env；希望跟随.env时删除对应JSON字段。`secrets` 区可热覆盖Key与上游URL，未设置的字段继承启动环境/默认值，不要填写空占位。

本地 Docker 插件 `v1.7.28` 会读取 Docker `1.6.31` 的服务配置；选择“Docker 服务端”后，文本、语音模型、SOCKS5 出口和 Gemini TTS 配置跟随服务端热更新，浏览器直连模式仍可独立选择模型。远程插件版为 `v1.7.27`。

`*_FALLBACK_TEXT_MODEL` 和 `*_FALLBACK_VOICE_MODEL` 是实际调用失败后的兜底模型。主模型发生超时、限流、模型不存在、上游错误或没有返回内容时，服务端最多自动降级一次；上游返回 401/403、服务端未配置 Key，或主模型与兜底模型相同时不会重复请求。切换过程会记录 `ai_model_fallback`，兜底仍失败时记录 `ai_model_fallback_failed`。

启动并检查：

```bash
docker compose up -d --build
docker compose ps
curl http://127.0.0.1:8787/health
```

首次部署/本轮升级先执行 `docker compose build --pull=false`，再执行 `docker compose up -d --force-recreate`。之后修改热字段无需重启；`.env` 中令牌、发布IP、工作空间及环境Key/URL修改后运行 `docker compose up -d --force-recreate`；也可将Key/URL写入secrets热覆盖。代码/依赖更新需重新构建。`PORT=8787` 和 `DB_PATH=/data/cache.db` 在当前Dockerfile固定，单独在.env添加这两个变量不会改变Compose。完整说明见中文配置文档。

停止服务：

```bash
docker compose down
```

1.6.40起默认通过宿主机目录 `/app/ws-ai-docker/data` 保存数据库（容器路径 `/data/cache.db`）。删除或重建容器不会删除宿主机目录。升级时如果旧数据还在 Docker 命名卷，先按 [部署说明](DEPLOYMENT.md) 运行 `scripts/migrate-data-volume.sh`；脚本验证新副本后保留旧卷，不要执行 `docker compose down -v`。

## 扩展配置

扩展选择“Docker 服务端”后填写：

- 服务地址
- 访问令牌
- 缓存命名空间（仅共享缓存使用）

Compose 默认只在宿主机 `127.0.0.1:8787` 发布服务，供同机 HTTPS 反向代理连接，不会直接暴露无 TLS 的端口。若反向代理运行在另一个容器中，应将两者接入同一 Docker 网络，并按实际拓扑设置 `PUBLISH_ADDRESS` 或调整网络发布方式；公网入口必须使用 HTTPS。

## 接口

- `GET /health`：健康检查，无需令牌。
- `POST /v1/service/status`：验证 Docker 服务及供应商 Key 配置状态。
- `POST /v1/ai/models`：读取当前供应商的文本或语音模型。
- `POST /v1/ai/generate`：服务端注入 Key 并生成文字结果。
- `POST /v1/ai/audio`：服务端注入 Key 并处理语音翻译。
- `POST /v1/cache/get`：批量读取，最多 100 个缓存键。
- `POST /v1/cache/set`：批量写入并设置 TTL。
- `POST /v1/cache/delete`：删除指定缓存键。
- `POST /v1/cache/clear`：清空指定命名空间。
- `GET /v1/cache/stats?namespace=...`：读取命名空间缓存数量。

除健康检查外，所有接口必须携带：

```http
Authorization: Bearer YOUR_CACHE_API_TOKEN
```

服务不会把 AI Key、访问令牌或请求正文记录到控制台日志。SQLite 使用 WAL 模式，并定期清理过期缓存数据。

服务日志会输出 JSON 事件，包括 AI 请求开始/完成、模型列表数量、缓存读取命中数、缓存写入数量、耗时和错误状态；不会输出 API Key、访问令牌或原始聊天正文。

## 百万条数据与服务器迁移

已加入服务端查询索引、独立读取线程和一致性备份/恢复工具。迁移步骤、配置与密钥保留要求、性能限制见 [DATA-MIGRATION.md](DATA-MIGRATION.md)。
