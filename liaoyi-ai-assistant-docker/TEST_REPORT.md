# 自动上传时效与覆盖范围验收 · 2026-10-18 · Docker1.6.12 / 插件1.7.18

- 只读远端核对：当前WhatsApp页保存的Docker地址为browser.88honpay.com，/health返回1.6.7，全局backup为空。当前页面仍显示1.7.13且连接失效，并提示在另一窗口使用；未接管其他窗口，未更改生产配置，另一个活跃窗口与账号级策略尚未核验。
- 修复聊天先等配置网络后入队、busy丢即时触发机会、大批单次采集限制、查看端不自动更新，以及“已启用”摘要不能区分失效/待上传。默认聊天周期及同步重试统一5秒；用户自定义间隔和字段选择保留。
- 生产模块 + 独立Docker HTTP + 虚构DOM + Chrome实测：资料修改218ms上传、4791ms后台自动显示；新加载消息5005ms上传、8872ms后台自动显示。样本为本机，非线上SLA；原始值见artifacts/realtime-20261018/latency-results.json。
- 插件新增首次离线无缓存入队/重启按新策略上传、2050条分批与节流、切换账号防错误上传、busy补跑、连接摘要分类测试；管理台验证自动刷新保留分页/展开、保护未提交筛选与导出快照、开关关闭后不发请求。服务端28项通过；两套Chrome冒烟/流程检查通过。完整范围与尚未实现项见REALTIME_BACKUP_AUDIT.md。

# 客户资料字段完整性验收 · 2026-10-18 · Docker1.6.11 / 插件1.7.17

- 字段对照：CUSTOMER_DATA_AUDIT.md覆盖客户名称、备注、阶段、意向、来源、重点、已选/未选标签、颜色/排序/归属、联系统计、客户端时间、服务端同步时间/版本、8项显示设置及内部索引。
- 修复：远程模式自动联系统计变化未入队；目录未显示已选标签，更新时间优先旧聊天时间；详情遗漏统计/显示设置，颜色只有提示；导出遗漏统计/设置和TXT颜色排序；身份取消后标签元数据和文件名仍可能带标识。
- 插件41/41通过；服务端28/28通过；管理台11项DOM及6项状态检查通过。覆盖0、false、多行备注、标签颜色/顺序、关闭显示不丢资料、真实同步SQLite/第二客户端恢复、跨账号隔离、导出字段与文件名排除身份。
- 两套Chrome浏览器检查通过，含1366/1024/768/390/320宽度的资料、聊天、导出与返回列表。运行镜像niuniu-admin:1.6.11的7个运行文件SHA-256与最终源码一致。
- 本地8787已更新至1.6.11，沿用独立LOCAL-PREVIEW数据卷；只为虚构演示客户补入联系统计和显示设置。未连接生产账号、未修改线上服务。统计来源与附件只保存链接的边界见字段检查表。

# 联系人备注显示验收 · 2026-10-18 · Docker1.6.10

- 确认原备注已在客户资料detail.profile.note内保存，但customers目录接口和列表没有展示该字段，详情字段名称也只有“备注”。目录接口现返回当前账号及客户的note，列表直接显示“联系人备注”，详情与资料导出字段名称统一。
- 增加目录备注断言和UI回归：备注显示、切换账号隔离、HTML按文本显示，原状态检查通过。未改动插件保存逻辑、资料同步格式和用户生产数据。

# 客户独立标签与同步验收 · 2026-10-18 · Docker1.6.9 / 插件1.7.16

- 本地8787预览运行独立niuniu-local-preview容器和niuniu-local-preview-data数据卷，工作空间LOCAL-PREVIEW，仅含虚构客户。已在应用浏览器打开并登录。
- 插件40项回归通过，包含客户2不显示客户1可选标签、不同客户可创建同名不同色标签、删除客户2同名标签不会影响客户1。
- Docker27项测试通过，其中新增4项覆盖：原共享标签复制迁移且幂等、客户选择/改色改名/排序/删除隔离、实际内容脚本入队并经SyncClient离线恢复与SQLite保存/第二客户端恢复、管理台只返回当前客户已选和未选标签且拒绝修改归属。
- 管理台原8项DOM及6项状态检查通过，两套Chrome冒烟与流程验收通过（含320/390/768/1024/1366宽度）。
- 另用原sync-background.js，通过localhost真实HTTP stage/run上传演示资料及标签；新后台存储状态可从Docker恢复相同资料、标签归属和未选标签。未连接真实WhatsApp资料或线上服务。
- 截图与HTTP验收记录位于artifacts/customer-tags-20261018。Docker服务与package.json版本一致为1.6.9；插件清单、页面和后台为1.7.16。

# 客户资料中心流程与布局验收 · 2026-10-18 · Docker1.6.8

- 已用原1.6.7部署ZIP和独立SAMPLE容器复现：刷新切回首个账号、导航仅滚动页面、聊天读取失败使客户资料空白。
- 新版客户资料、聊天记录和数据导出为独立视图。客户目录完整显示，资料侧面板与聊天阅读区分别布局，手机通过功能菜单和返回列表操作。
- 服务端23/23测试通过，原DOM8/8回归通过；新增状态验收6项通过：已应用筛选保留、资料导出字段白名单、旧401不能注销新会话、新插入数据后分页选择保留、返回列表不被延迟刷新撤销、刷新失败保留已有资料。
- 独立只读复核额外验证：101账号前插入150账号，刷新翻至第三页仍保留所选账号。
- 两套Chrome验收通过：原浏览器冒烟保留账号归属、资料与聊天状态、TXT/JSON导出、账号切换和退出覆盖；新增流程验收验证独立资料API、仅资料客户导出、聊天失败重试、筛选与分页刷新保留，以及1366/1024/768/390/320宽度的资料、聊天与返回列表，无页面横向溢出。
- 镜像niuniu-admin-flow:1.6.8构建通过，健康接口版本与package.json一致。新版源码ZIP由scripts/package-server.py生成，逐文件SHA-256清单与ZIP校验通过；旧版ZIP保留。
- 全部使用虚构SAMPLE资料与测试令牌，测试容器自动清理。未接触生产数据卷、未访问WhatsApp登录资料、未部署线上。

本轮可复用检查：`node --test tests/admin-ui.test.cjs tests/admin-state.test.cjs`（需要jsdom），`node tests/admin-browser.cjs` 与 `node tests/admin-flow-browser.cjs`（需要playwright、Chrome、Docker；镜像可通过ADMIN_TEST_IMAGE指定）。

# 默认同步、全部上下文与缓存升级验收 · 2026-10-17 · Docker1.6.7 / 插件1.7.13

- 用户已明确选择“升级后自动清理一次AI缓存”。实现仅清理可再生成的本地AI请求缓存，以及已连接账号的Docker共享缓存命名空间；不清理客户资料、聊天备份、备份队列和永久消息译文/AI结果。真实运行中在升级加载后触发，当前测试未访问用户浏览器或线上实例。
- 插件新连接偏好默认启用。缺少地址/令牌时明确提示待配置，未识别账号不请求远程，用户已有显式关闭继续保留。本地/共享AI缓存默认开启。
- 全链路支持 `ai.contextMessageCount="all"`：前端选择、归一化、后台、Docker校验及热覆盖；包含当前消息前已加载的全部历史，超过100条不裁剪；0禁用、1–100取指定数量。不会自动抓取未加载历史，仍受上游输入上限约束。
- 实际/示例与插件默认角色/回复提示词同步整理：角色负责中西医疗沟通风格、理解步骤和事实边界，回复任务固定输出三项suggestions JSON，不与翻译三段格式冲突。旧运行配置完整备份在`config/runtime.repair-defaults-g86x2j14.json`，未改服务端密钥。
- 插件29项测试通过：含缺省/关闭偏好、缺配置不联网、0/all/>100条上下文、提示词契约、本地/共享升级清理去重、重启持久化、失败重试与永久数据保留；其他客户、备份与悬浮工具回归通过。
- Docker23项服务端测试通过，配置校验与Compose解析通过，镜像构建通过。
- Chrome本地SAMPLE场景通过：加载生产前后台脚本通信、默认同步勾选/待配置、all选项、两个缓存开关、本地首次清理、刷新保留新缓存，无外部请求/脚本错误。截图默认写入系统临时目录`niuniu-defaults-browser/`，可用`DEFAULTS_BROWSER_ARTIFACTS`覆盖；不含真实客户数据。
- 升级方式：服务器先执行`docker compose up -d --build`，再重新加载插件并刷新WhatsApp。all类型需要新客户端及1.6.7服务端，后续提示词/缓存参数仍可热更新。

---

# 中文注释与热配置完善验收 · 2026-10-17 · 1.6.6

- 已为实际 `config/runtime.json` 与示例增加129条 `_comments` 中文说明，覆盖所有受支持业务字段、密钥和接口路径；说明不回传、不形成受管字段、不改变业务版本。`.env.example`逐项标注热/冷边界，Compose与Dockerfile补齐中文说明。原`runtime.local.json`备份保留。
- 新增 `.env` 的缓存TTL/命名空间容量热更新；范围错误、模型/引号错误与文件暂时缺失保留上一份有效快照；`service/status`可查询`cachePolicy`与`runtimeEnv.stale`。TTL仅影响新写入，容量仅在对应命名空间下次写入时裁剪可过期缓存。
- 新增Groq/智谱基础地址secrets热覆盖，Compose补齐两家Key/地址启动透传。保留完整OpenAI请求URL所需的查询参数，基础地址不能带待拼接路径前的查询串。
- 清除此前默认配置的空Cloud TTS Key/地址占位，避免遮蔽环境与默认值。保留所有非空实际配置。最终验证发现实际文件的角色/回复提示词有未转义的换行和双引号，修复JSON编码但保留文字；原件保存为`config/runtime.repair-30c7sxba.json`，已从Git和镜像构建排除。
- Docker22项服务端测试全部通过；管理台8项DOM回归通过；Compose解析、实际/示例配置校验、镜像构建通过。Chrome实测管理台账号/客户/内容/导出与手机布局通过。测试仅使用独立SAMPLE数据，不访问付费上游，不部署线上、不修改生产卷。
- 一次性升级需`docker compose up -d --build`；之后按中文配置说明选择热更新或重新创建容器。配置与冷热参数矩阵见 `config/runtime.example.zh-CN.md`。

---

# Docker 备份管理台验收 · 2026-10-17 · 1.6.5

## 本轮交付

- 新增服务器 `/admin/` 可视化入口，服务根路径自动跳转，浏览所有账号 → 客户会话 → 已备份内容。包含备份总览、客户资料/标签、全文检索、消息分页和字段选择导出。
- 默认复用 `CACHE_API_TOKEN`，可选独立 `BACKUP_ADMIN_TOKEN`；独立令牌与插件令牌职责分开。页面不持久化令牌，不缓存聊天数据；切换账号/筛选、退出和令牌失效时清除旧范围及失效的在途结果。
- 当前工作空间查询隔离；只读管理接口，不包含修改或删除。沿用原数据库，无需迁移。

## 验证结果

- Docker 构建通过（Node22，非root node用户），Compose配置解析通过。
- 服务端19项测试全部通过：新增管理视图/分页/独立鉴权/真实HTTP查询/账号-JID关系核对，原15项同步、备份、热配置测试回归通过。
- 管理台DOM测试8项全部通过：全部账号与归属、资料/译文、跨页导出白名单、切换账号时旧消息及导出取消、筛选加载时防旧数据导出、HTML按文本显示/附件URL处理、退出与401清理。
- 新增客户关系核对：严格按工作空间 + 登录账号 JID + 客户会话 JID 对应；同名不合并；管理台列出仅资料、仅聊天、已删除资料保留聊天及名称差异状态。
- 真实Chrome实测通过：新镜像1.6.5首页跳转、登录、三账号浏览、客户资料、原文/译文、JSON下载、切换账号、390px手机布局无横向溢出、退出；控制台无错误。截图及导出为 `artifacts/admin-console/` 内的 SAMPLE 数据。
- 测试容器使用临时独立数据库并已停止清理；未连接或部署线上服务。更新服务器镜像后访问服务域名 `/admin/` 即可读取原数据卷。

---

# 本地验收记录 · 2026-10-17 · 1.6.2 / 插件 1.7.2

## 1.6.2 / 插件 1.7.2 回归

- 插件：全量 `tests/*.test.cjs` 共 140 项，139 项通过，1 项按设计跳过；跳过项需要隔离 Chrome、loopback Docker 服务和 `PLAYWRIGHT_MODULE`，不连接用户 Chrome 或真实 WhatsApp 账号。
- Docker：`integration.test.js` 14 项通过，新增 Gemini TTS `/v1/tts/generate`、WAV 响应和热配置断言；测试上游为本机 HTTP 模拟，不调用真实 Gemini。
- 语音桥接：Edge MP3、Gemini WAV、下载扩展名、原生附件预览和会话/账号切换保护均通过；默认标签删除及 `deletedTagIds` 远程同步通过。
- 未部署生产、未上传真实客户/聊天、未在真实登录 WhatsApp 页面发送消息，未重新打包 DMG。

## 1.6.1 回归

- 插件：translation.test.cjs 73项、chat-export.test.cjs 42项（含子测试）、backup-sync.test.cjs 6项，合计121项通过。新增折叠分区默认状态及按当前客户写入、旧账号/旧会话/未就绪拒绝修改、远程配置尚未返回时初始化受管字段断言。
- Docker：integration.test.js 14项通过；新增客户悬浮开关布尔校验、文件修改下次读取生效及managed字段断言。镜像shardx-gateway:1.6.1构建成功，Compose及实际最小配置/完整示例校验通过。业务热配置现74个字段，未覆盖实际runtime.json。
- 隔离Chrome：sync-ui.test.cjs 1项通过。真实插件脚本和worker连接专用临时Docker，仅使用虚构客户；权限与WhatsApp身份模块为模拟，不是真实已登录页面验收。
- 覆盖：资料库默认收起/选择后展开资料、客户B未保存草稿保留；悬浮球只修改当前聊天A，标签搜索、阶段、重点、打开当前客户资料；拖动后不误展开、位置写入及新页面恢复、开关隐藏/显示；480px弹层及320px超长标签不溢出；原跨浏览器资料/备份读取、离线队列、无当前会话保护继续通过，无pageerror。
- 本轮保持绿色视觉并使用渐进展开，未改翻译业务逻辑、原生消息操作或聊天数据悬浮工具。实际.env、密钥、数据卷及ShardBrowser内置扩展未改；未部署生产、上传真实资料、发送真实消息或打DMG。

截图：[折叠布局](/Users/macbock/Downloads/ShardX/shardx-web-assistant-local/captures/docker-sync-isolated-1.6.1.png)、[窄窗口快捷工具](/Users/macbock/Downloads/ShardX/shardx-web-assistant-local/captures/customer-quick-narrow-1.6.1.png)、[远程聊天资料库](/Users/macbock/Downloads/ShardX/shardx-web-assistant-local/captures/docker-backup-isolated-1.6.1.png)。均为隔离模拟页面。

最终窄屏补测一度捕获异步pageerror：连接状态先恢复而热配置尚未返回时，渲染访问未初始化的managed.customer。补齐remoteSync.managed初始空对象并增加回归，保留pageerror零异常断言，不隐藏或忽略该错误。

最终代码变更后121项插件回归、14项Docker集成和1项隔离Chrome均已重跑通过；专用临时容器shardx-gateway-161-validation已停止并自动移除，未触碰生产容器或数据卷。

复测沿用下方命令，Docker镜像版本改为1.6.1。浏览器测试须指向空白loopback专用服务并提供SHARDX_TEST_GATEWAY和PLAYWRIGHT_MODULE；不连接用户浏览器。用户需重新加载独立插件并刷新WhatsApp确认页面/后台均1.6.1，远程Docker须升级后才接受新热配置字段。本页草稿不会跨刷新保存，正式资料仍需点击保存；悬浮位置只保存在当前浏览器。

## 1.6.0 回归

- 插件：translation.test.cjs 70项、chat-export.test.cjs 42项（含6个子测试）、backup-sync.test.cjs 6项，合计118项通过，无失败/跳过。Node20.19.5，使用现有jsdom测试依赖。
- Docker：integration.test.js 14项通过。实际SQLite、HTTP子进程、本机模拟AI上游，覆盖全库搜索、分页、账号/workspace隔离、完整模板及提示词别名优先级。
- 隔离Chrome：sync-ui.test.cjs 1项通过。真实插件脚本/worker代理与专用临时Docker，验证标签新建、改名改色、搜索与使用客户数；跨浏览器资料/聊天恢复；按标签查备份、会话内正文查找；选择第二客户只修改该客户；离线队列与无当前会话保护。
- 修后定向只读复审通过；额外复核远程首页/下一页等待中提取本地会话不混入旧消息。最终改动后插件、Docker和隔离Chrome均重跑通过，专用测试容器已清理。
- 镜像shardx-gateway:1.6.0构建成功；Compose校验、最小runtime.json及完整runtime.example.json校验通过。73个业务配置字段（含兼容元数据/别名），六类提示词说明见[HOT_CONFIG.md](/Users/macbock/Downloads/ShardX/liaoyi-ai-assistant-docker/HOT_CONFIG.md)。没有将完整模板覆盖到实际运行配置。

本轮新增与修复：

- 标签保留稳定ID，改名改色不解除绑定；客户结果列表不依赖WhatsApp虚拟列表已加载行。搜索号码、备注、来源、阶段、意向、标签；点击编辑不发送消息。
- 备份按联系人/标签及正文、输入原文、译文、引用、语境和建议做字面子串检索，展示命中摘要与总数；查询失败不污染分页条件。
- 跨账号分页、复制和导出拒绝旧快照；请求途中切换选项不改错客户名称。提取本地会话会废弃远程分页，进行中的旧远程页也不能混入本地快照。
- AI旧响应按账号、会话、消息ID、正文及DOM有效性校验后才显示/持久化；远程缓存按账号隔离，本地模式兼容历史无账号前缀结果。
- 统计/重点开关、AI独立语言、选择器、自动翻译、0–100条上下文及样本实际接入请求；5秒备份配置有独立秒级调度，不再受15秒配置同步限制。

中间失败及处理：隔离测试最初尝试点击折叠区域里的按钮，修正为先展开；随后立即检查异步落库导致断言过早，在保留本地记录及远端最终值断言的前提下等待同步完成。只读复核发现跨账号/跨客户分页及异步回填问题后先补修，再增加对应公开回归；没有放宽断言或将失败标为通过。

截图：[客户与标签](/Users/macbock/Downloads/ShardX/shardx-web-assistant-local/captures/docker-sync-isolated-1.6.0.png)、[远程聊天检索](/Users/macbock/Downloads/ShardX/shardx-web-assistant-local/captures/docker-backup-isolated-1.6.0.png)，均为虚构数据。界面人工检查了固定导航、滚动内容、客户结果与匹配摘要。

复测命令：

```sh
# /Users/macbock/Downloads/ShardX/shardx-web-assistant-local
NODE_PATH=/tmp/codex-waexp-ui-test/node_modules /Users/macbock/.nvm/versions/node/v20.19.5/bin/node --test tests/translation.test.cjs tests/chat-export.test.cjs tests/backup-sync.test.cjs

# /Users/macbock/Downloads/ShardX/liaoyi-ai-assistant-docker
docker build -t shardx-gateway:1.6.0 .
docker run --rm --mount type=bind,src="$PWD/tests",dst=/app/tests,readonly --mount type=bind,src="$PWD/config",dst=/app/config,readonly --mount type=bind,src=/Users/macbock/Downloads/ShardX/shardx-web-assistant-local,dst=/extension,readonly -e EXTENSION_TEST_PATH=/extension shardx-gateway:1.6.0 node --test tests/integration.test.js
```

浏览器测试需专用空白loopback Docker服务，按下方历史章节的环境变量运行；不能指向生产数据库。权限允许与WhatsApp DOM/内部身份模块均为模拟，不构成真实已登录页面、真实上游接口或远程部署验收。没有上传真实客户/聊天、修改实际密钥、部署生产、更新ShardBrowser内置副本或打包DMG。用户需要重新加载独立扩展并刷新WhatsApp；远程Docker服务需升级代码才能使用新检索接口。历史版本自动备份默认关闭；当前1.6.14新安装默认开启，浏览器后台节流可能延迟备份。

## 1.5.0 回归

- 插件：translation.test.cjs 62项、chat-export.test.cjs 29项、backup-sync.test.cjs 5项，合计96项通过（Node 20.19.5，DOM测试使用现有jsdom依赖）。
- Docker服务端：integration.test.js 12项通过（Node22、实际better-sqlite3、真实HTTP子进程与本机模拟AI上游）。
- 隔离Chrome：sync-ui.test.cjs 1项通过，加载真实插件脚本/worker代理，连接独立临时Docker服务；A浏览器保存客户资料并备份2条模拟消息，B浏览器读取同账号资料和聊天备份，离线重启及无会话保护通过。权限弹窗仍为模拟允许，不等于实际扩展安装权限验证。
- 当前源码镜像 shardx-gateway:1.5.0 构建成功；Compose语法校验通过，未创建.env。
- 插件清单、页面、后台、Docker包及服务版本均为1.5.0。未修改ShardBrowser内置扩展副本，未重新打包DMG。

新增覆盖：相同消息去重、追加译文、编辑失效缓存、撤回状态、采集时间水位、批次回滚、账号/会话/workspace隔离、消息和会话分页、SQLite重开恢复、缓存清理不删聊天、关闭备份保留队列、字段过滤、队列容量和存储失败、worker重启恢复、远程提示词变更后不复用旧AI缓存、五类任务提示词下一请求覆盖、远程备份读取与TXT/JSON导出。

截图：[备份跨浏览器读取](/Users/macbock/Downloads/ShardX/shardx-web-assistant-local/captures/docker-backup-isolated-1.5.0.png)，[客户恢复](/Users/macbock/Downloads/ShardX/shardx-web-assistant-local/captures/docker-sync-isolated-1.5.0.png)。均为虚构客户与测试消息。

本轮修复：结构相同但属性顺序不同的消息不再误报更新；相同重采集推进时间水位，较旧采集不能覆盖新记录；session导出方向、字段字典与includeRevoked严格校验；界面关闭备份时手动和自动采集均停止。

复测命令（两个项目分别执行）：

```sh
# /Users/macbock/Downloads/ShardX/shardx-web-assistant-local
NODE_PATH=/tmp/codex-waexp-ui-test/node_modules /Users/macbock/.nvm/versions/node/v20.19.5/bin/node --test tests/translation.test.cjs tests/chat-export.test.cjs tests/backup-sync.test.cjs

# /Users/macbock/Downloads/ShardX/liaoyi-ai-assistant-docker
docker build -t shardx-gateway:1.5.0 .
docker run --rm --mount type=bind,src="$PWD/tests",dst=/app/tests,readonly --mount type=bind,src=/Users/macbock/Downloads/ShardX/shardx-web-assistant-local,dst=/extension,readonly -e EXTENSION_TEST_PATH=/extension shardx-gateway:1.5.0 node --test tests/integration.test.js
```

真实远程服务器、真实WhatsApp账号兼容、生产密钥及真实Google/AI上游仍未测试；本轮没有上传真实客户/聊天或改变已有浏览器登录。当前1.6.14新安装自动备份默认开启，已有账号的显式关闭设置继续保留。热配置仅限支持的数据字段和提示词，不支持远程下发执行JavaScript；代码/新功能和部署参数变化仍需升级插件或重建容器。

## 1.4.0 历史验收

## 结果

- 原有 tests/translation.test.cjs：62/62。
- 服务端 tests/integration.test.js：8/8（Node22、实际better-sqlite3、真实子进程HTTP服务）。
- 插件 tests/sync-ui.test.cjs：1/1（隔离Chrome，真实content/bridge/worker脚本，本机DockerHTTP）。
- Docker镜像 shardx-gateway:1.4.0 构建成功。
- Docker Compose config --quiet 通过（仅进程传入test-only模拟令牌，未创建.env）。

服务端覆盖：两独立客户端恢复、空数据不覆盖、账号与workspace隔离、JID去设备号、离线持久队列重启重试、非重叠合并、冲突保留双方、墓碑同步、批次回滚、缓存清理不删资料、数据库重开恢复、热配置失效保留上次值、密钥不回传、Google免费默认、鉴权及旧缓存接口。HTTP模拟上游额外确认模型、提示词、参数和API Key修改后不重启即生效。

浏览器覆盖：实际加载插件现有聊天导出依赖及新增同步脚本；两个独立客户端填写同一模拟连接后恢复备注/来源；第三客户端使用缓存重启且模拟离线时立即恢复资料并将新改动写入扩展队列；无当前会话时保存禁用；远程模式本地API Key输入禁用；页面没有未处理脚本错误。

截图：/Users/macbock/Downloads/ShardX/shardx-web-assistant-local/captures/docker-sync-isolated-1.4.0.png。左侧联系人、备注、来源均为模拟内容。

## 复测

翻译回归：

    node --test --test-reporter=spec /Users/macbock/Downloads/ShardX/shardx-web-assistant-local/tests/translation.test.cjs

服务端（在Docker目录执行，源码只读挂载）：

    docker build -t shardx-gateway:1.4.0 .
    docker run --rm --mount type=bind,src="$PWD/tests",dst=/app/tests,readonly --mount type=bind,src=/Users/macbock/Downloads/ShardX/shardx-web-assistant-local,dst=/extension,readonly -e EXTENSION_TEST_PATH=/extension shardx-gateway:1.4.0 node --test --test-reporter=spec tests/integration.test.js

浏览器集成：仅指向临时、空的本机测试服务，不能对生产服务运行此测试。SHARDX_TEST_GATEWAY传入该服务的loopback源地址；PLAYWRIGHT_MODULE指向已安装Playwright模块；测试使用硬编码的test-only凭证并创建虚构资料。测试使用独立headless Chrome，不连接用户Chrome profile。未传这些变量时浏览器测试会明确skip。

## 尚未验证的部署边界

- 未部署到用户远程服务器，未使用真实生产令牌，未上传历史客户或聊天正文。
- Chrome可选源权限弹窗在隔离测试中模拟允许；实际扩展重新加载和弹窗确认需用户操作。权限请求在用户点击消息到达后台时立即发起，先于存储/网络await，遵循Chrome权限API的用户手势约束。
- WhatsApp内部登录身份模块导出以已捕获源码为依据，新增get-sync-identity在隔离页面用模拟模块验证；真实已登录页面须重新加载插件后复核。内部模块不兼容时暂停同步，不按名字猜测。
- Google/付费上游在本轮未使用真实客户正文调用；Google用模拟响应测试，AI用本机模拟上游测试。
- 其他并行加入的聊天导出独立单元测试依赖jsdom，本轮未安装该依赖、未将其算入上述62项；其页面脚本加载与新增同步共存已在浏览器集成测试覆盖。
