# runtime.json 中文配置说明

`runtime.json` 是 Docker 业务热配置文件。运行文件和示例现在各含131条 `_comments` 中文说明：键为配置路径，值为说明。JSON 标准不允许写 `//` 或 `/* */`，请编辑说明字典；不要把本Markdown文件内容复制进JSON。`_comments` 不返回客户端、不形成只读受管项、不改变业务配置版本。

第一次使用带注释的文件前，先随本目录升级代码并执行一次 `docker compose up -d --build`；旧代码不认识 `_comments`，会将其视为未知配置区。

## 热更新方式

- 保存 `config/runtime.json` 后，服务下一次 API 请求重新读取；页面约 15 秒轮询后应用业务配置。
- 编辑器使用临时文件替换保存也可以生效，Compose 已挂载整个项目目录。
- 配置错误会保留上一份有效配置，并在 `/v1/config` 返回 `stale:true`。
- `.env` 的缓存范围/引号/模型格式错误也保留上一整份有效的模型和缓存设置，`POST /v1/service/status` 的 `runtimeEnv.stale` 为true。启动后未曾读到有效文件时使用镜像/启动环境默认值。
- 服务端明确写入的字段会覆盖账号同步值；删除字段即可恢复账号自定义。
- `ai.model/voiceModel/fallbackModel/fallbackVoiceModel` 明确写入后会优先于 `.env` 的默认模型；要跟随 `.env`，删除对应JSON字段，注释可以保留。

## 业务区

- `customer`：客户资料界面显示开关。`deletedTagIds` 用于永久隐藏已删除标签。
- `translation`：普通翻译收发方向、自动翻译、缓存开关和 TTL；悬浮时间默认使用 `America/Mexico_City`（墨西哥城时间），显示在 WhatsApp 当前聊天顶部右侧操作区，默认字号20px（可设10–32px）。拖动偏移保存在浏览器本地，不随 Docker 热配置同步。
- `translationService`：普通翻译提供商与兜底顺序。默认 `zhipu`，失败时按 `groq`、`google`、`gemini` 顺序尝试。
- `ai`：文本/语音模型、TTS、温度、上下文、五类任务提示词、输入框选择器和 AI 缓存。
- `session`：聊天导出悬浮工具、导出方向、撤回消息和导出字段。
- `backup`：Docker 聊天备份总开关、自动备份间隔、批量大小，以及正文、发送人、时间、引用、状态、原文、译文、AI 结果、附件链接的选择。

本轮默认：`ai.cacheEnabled=true`、`ai.remoteCacheEnabled=true`、`ai.contextMessageCount="all"`；新安装 `backup.enabled=true`、`backup.autoBackup=true`、`backup.intervalSeconds=5`。已有账号的显式关闭设置继续保留。all包含当前会话已加载的全部历史，不自动抓取未加载消息；`0`关闭历史，`1–100`限定最近条数。完整历史可能超出上游输入容量，此时请求明确报错，不悄悄改成仅100条。

远程存储默认开关属于插件本地连接偏好，不在此文件内保存URL/访问令牌；新安装默认勾选，填写地址/令牌并授权后才开始连接，已有显式关闭继续保留。1.7.18升级自动清理一次AI请求缓存；本地与每个已连接账号的共享缓存分别记录成功状态，失败重试，不清理永久客户或聊天资料。

## secrets 区

以下字段只保存在 Docker 服务器，不返回浏览器，并支持下一请求热更新。8787“配置文件”页底部可以只写方式保存新值或删除服务器覆盖；页面只显示是否已配置，不回显原值：

`GEMINI_API_KEY`、`OPENAI_API_KEY`、`GROQ_API_KEY`、`ZHIPU_API_KEY`、`GOOGLE_TRANSLATE_API_KEY`、`GOOGLE_CLOUD_TTS_API_KEY`、`GEMINI_API_BASE_URL`、`OPENAI_CHAT_URL`、`OPENAI_RESPONSES_URL`、`OPENAI_TRANSCRIPTIONS_URL`、`OPENAI_MODELS_URL`、`GOOGLE_CLOUD_TTS_BASE_URL`、`GROQ_API_BASE_URL`、`ZHIPU_API_BASE_URL`、`SOCKS5_PROXY`。`GOOGLE_TRANSLATE_API_KEY` 用于普通翻译官方 Cloud Translation v2，`GOOGLE_CLOUD_TTS_API_KEY` 仅用于语音合成。

字段缺省时继承启动环境/默认地址；空字符串明确清空。请按实际需要添加少量字段，不要批量加入空字符串占位。地址必须是 `http://` 或 `https://`，不能带用户名、密码；`*_BASE_URL` 基础地址不带查询串或片段，完整请求URL允许服务要求的查询参数（例如`api-version`）。Groq/智谱填写基础地址，服务自动拼接 `/chat/completions`；OpenAI除单独说明外填写完整请求URL。

`SOCKS5_PROXY` 使用 `socks5://host:port`，也支持 URL 编码的用户名密码；配置后除智谱外的外部 AI、翻译和 TTS 请求共用该出口。智谱翻译（含兜底）和模型列表固定直连，包括自定义 `ZHIPU_API_BASE_URL`。代理凭据不返回客户端，未配置时保持直连。

提示词字符串内的换行需写成 `\n`，正文双引号需写成 `\"`，推荐使用能格式化JSON的编辑器。不能把多行原文直接粘在未转义的双引号内，否则会导致整份新配置失效。

## 不能通过 runtime.json 热更新的参数

`PUBLISH_ADDRESS`、`WORKSPACE_ID`、`CACHE_API_TOKEN`、`BACKUP_ADMIN_TOKEN` 及 `.env` 中的 Key/URL 是启动配置；修改后执行：

```bash
docker compose up -d --force-recreate
```

仅运行 `docker compose restart` 不会更新已创建容器的环境变量，见 [Docker Compose restart 官方说明](https://github.com/docker/compose/blob/main/docs/reference/compose_restart.md)。

容器 `PORT=8787`、`DB_PATH=/data/cache.db` 在当前Dockerfile固定；单独在 `.env` 添加这两个字段不会改变Compose内部设置。变更内部端口要同步修改Dockerfile、Compose端口映射和健康检查；变更数据库路径需仍挂载永久数据目录，否则会打开另一份空数据库。工作空间切换也不会迁移旧资料。这些边界不适合在运行中直接热切换。

`RUNTIME_CONFIG_PATH`、`RUNTIME_MODEL_CONFIG_PATH`、restart策略、健康检查频率、数据卷位置/映射同样由Compose在创建容器时确定，修改Compose后重建容器。

修改服务代码、依赖或管理台静态文件时执行：

```bash
docker compose up -d --build
```

## .env 中的热更新字段

以下字段由服务通过挂载的 `.env` 按请求重新读取：

- `GEMINI_DEFAULT_TEXT_MODEL`
- `GEMINI_DEFAULT_VOICE_MODEL`
- `OPENAI_DEFAULT_TEXT_MODEL`
- `OPENAI_DEFAULT_VOICE_MODEL`
- `GEMINI_FALLBACK_TEXT_MODEL`
- `GEMINI_FALLBACK_VOICE_MODEL`
- `OPENAI_FALLBACK_TEXT_MODEL`
- `OPENAI_FALLBACK_VOICE_MODEL`
- `CACHE_DEFAULT_TTL_DAYS`
- `CACHE_MAX_ENTRIES_PER_NAMESPACE`

默认TTL范围1–365天，仅影响未显式传`ttlSeconds`的新缓存写入；不会重置旧条目的过期时间。容量范围1000–1000000，缩小容量在下一次向对应命名空间写入时裁剪最旧缓存，不影响永久客户/聊天表。

热加载 `.env` 的字段只支持单行字面值和可选引号/注释，不进行 `${变量}` 展开；有引号时请闭合。字段缺失或空字符串继承启动默认值。

Key 和上游 URL 如果直接改 `.env`，容器内启动环境不会改变；需要热更新时请改 `secrets`，需要改启动环境时执行 `--force-recreate`。

## 一览表

| 配置位置与参数 | 生效方式 | 备注 |
| --- | --- | --- |
| `runtime.json` 业务区全部受支持字段 | 下一相关请求，插件页面约15秒应用 | 旧译文不自动重算；TTS参数按提供商适用 |
| `runtime.json.secrets` Key、上游URL、SOCKS5代理 | 下一请求 | 服务端覆盖，客户端看不到真实值 |
| `.env` 八个默认/兜底模型 | 下一状态/AI请求 | 文件中的`ai`模型优先 |
| `.env` 缓存默认TTL和容量 | 下一缓存写入 | 错误值保留有效快照 |
| `.env` 令牌、发布IP、workspace、Key/URL | 重新创建容器 | Key/URL可改走secrets实现热更新 |
| 内部端口、DB路径、配置挂载路径、卷 | 修改Dockerfile/Compose并重建 | 不会仅凭修改`.env`生效 |
| 业务代码、依赖、镜像内管理台文件 | 重建镜像并重新创建容器 | 运行配置不包含可执行代码 |

Key/模型名称本身是否被供应商支持需要以实际供应商为准，结构校验不会发起付费API探测。
