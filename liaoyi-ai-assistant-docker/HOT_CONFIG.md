# 全量业务热配置参数 · 1.6.7

运行文件：`/Users/macbock/Downloads/ShardX/liaoyi-ai-assistant-docker/config/runtime.json`。
完整可复制模板：`/Users/macbock/Downloads/ShardX/liaoyi-ai-assistant-docker/config/runtime.example.json`。
中文说明：[config/runtime.example.zh-CN.md](config/runtime.example.zh-CN.md)。实际运行文件与模板含 `_comments` 说明字典（合法JSON），不下发客户端、不影响业务版本；不能使用 `//` 注释。首次使用需先升级本轮服务代码。
校验实现：`/Users/macbock/Downloads/ShardX/liaoyi-ai-assistant-docker/runtime-config.js` 的 `CONFIG_FIELDS`。

运行文件当前已填入一套完整默认值，首次部署无需再复制模板。服务端明确写入的字段会覆盖账号已同步设置；如需恢复某个账号或某个设置的自定义值，删除对应区或字段即可。**包括六类提示词，不限于语言和模型**。未知字段、错误类型和超出范围的值会使整份新配置无效，继续沿用上次有效文件；`POST /v1/config` 返回 `stale:true`。

优先级：插件默认 < 账号已同步配置 < 文件明确指定字段。删除文件字段可恢复账号自定义。对象字段 `session.fields`、`translation.conversations` 按整个字段替换，不与账号字典逐项合并。业务区单区上限128Ki字符；不要把聊天正文放进配置文件。

每次服务端请求读取文件；页面约15秒刷新配置。受文件管理的表单项只读。任务提示词、模型和样本在下一次AI请求应用；普通Google免费翻译不读取AI提示词或样本。已生成的旧译文不会因改提示词自动全部重算，手动重新翻译可使用新配置。

## 8787 管理台配置入口

进入“系统配置”后，**显式配置**用于开关、参数和业务热字段；“配置文件”用于完整编辑 `runtime.json` 中的结构型高级字段。模型与缓存卡片单独编辑挂载的 `.env` 中八个默认/兜底模型、共享缓存 TTL 和空间上限，保存时只改允许字段，不回传或覆盖 API Key。文本/语音模型输入支持读取上游模型列表；读取失败时仍可直接在配置文件中填写模型 ID。

服务端密钥、上游地址和 SOCKS5 代理可在“配置文件”页底部单独管理。输入值采用只写方式，页面只显示是否来自启动环境或服务器覆盖，永不回显密钥；可逐项删除服务器覆盖并回退启动环境/默认值。更新后下一次相关请求生效。密钥列表接口只返回布尔状态。

普通翻译的 `fallbackOrder` 在显式表单中按“顺序1、顺序2、顺序3”选择并保存；每个供应商只可出现一次，主服务不能重复进入兜底，留空表示禁用供应商兜底。完整提示词、TTS 参数、语言、选择器和样本均支持显式配置；逐会话翻译覆盖字典等结构型字段可在“配置文件”JSON 中修改。服务端保存前会校验未知字段、类型和范围，保存失败保留上一份有效文件。

管理台使用以下受保护接口：`POST /admin/api/runtime-config` 保存业务 JSON，`POST /admin/api/secrets` 读取密钥状态并只写入/删除服务器覆盖，`POST /admin/api/model-config` 保存模型/缓存 `.env` 参数，`POST /admin/api/models` 与 `POST /admin/api/translation-models` 读取上游模型列表。所有接口都要求管理令牌；状态和模型接口不返回密钥值。

## 客户管理 `customer`

全部为布尔值，默认均为 `true`：

| 字段 | 效果 |
| --- | --- |
| `showTags` | 左侧联系人显示最多10个标签 |
| `showNote` | 显示备注内容 |
| `showStage` | 显示客户阶段 |
| `showIntent` | 显示客户意向 |
| `showSource` | 显示客户来源 |
| `showStats` | 显示网页已加载消息数、最近联系信息 |
| `showImportant` | 显示重点客户标记 |
| `floatingEnabled` | 显示客户快捷悬浮球；1.6.1新增，与session区的导出悬浮工具开关独立 |

本地入口为“客户管理 → 界面与快捷工具”。服务端明确指定的字段在插件中只读；删除该覆盖后恢复账号设置。悬浮球拖动位置仅存于当前浏览器扩展的 `shardx.customerQuick.position.v1`，不是热配置，不跨浏览器同步。客户资料库及各功能分区默认收起，当前页面内保留展开状态。

客户资料、标签名称/颜色/绑定是**永久业务数据**，通过客户管理和同步接口管理，不是 `runtime.json` 中的显示参数。标签改名改色保持原ID，不会解除客户绑定。搜索标签可看使用客户数；搜索客户包含号码、备注、来源、阶段、意向和标签，结果从已恢复资料中查找，不依赖左侧虚拟列表是否加载。点击结果编辑对应客户，不自动打开/发送聊天；“定位左侧联系人”只能定位网页当前已加载的对应联系人，未加载时会说明。

## 普通翻译 `translation`

| 字段 | 类型 / 默认 | 效果 |
| --- | --- | --- |
| `schemaVersion` | 固定 `3` | 兼容版本；模板保留3 |
| `autoIncoming` | boolean / true | 收到消息自动翻译 |
| `translateOnSend` | boolean / true | 发出前翻译；失败保留草稿 |
| `incomingSource` | 语言 / auto | 来信源语言 |
| `incomingTarget` | 语言 / zh-CN | 来信显示语言 |
| `outgoingSource` | 语言 / zh-CN | 输入原文语言及我方消息本地释义语言 |
| `outgoingTarget` | 语言 / es | 实际发送给对方的语言 |
| `cacheEnabled` | boolean / true | 普通译文缓存 |
| `cacheTtlDays` | 整数1–365 / 15 | 缓存有效期 |
| `floatingShowTime` | boolean / true | 在 WhatsApp 聊天顶部右侧操作区悬浮显示地区时间 |
| `floatingTimeZone` | IANA时区 / `America/Mexico_City` | 地区时间的时区，默认墨西哥城时间 |
| `floatingFontSize` | 整数10–32 / `20` | 悬浮时间字号，单位px，立即热更新 |
| `floatingPosition` | `chat-header` | 悬浮在当前聊天顶部右侧操作区（搜索/更多按钮附近）；旧版 `above-translation` / `below-translation` 值仍可读取并迁移为此位置 |
| `conversations` | 对象 / {} | `wa:<JID>` → `{autoIncoming:boolean,translateOnSend:boolean}`；单会话开关优先于全局 |

拖动悬浮时间可在聊天顶部操作区调整位置；偏移保存在当前浏览器本地存储中，刷新页面后恢复，不通过 Docker 热配置同步。

语言代码：`zh-CN, zh-TW, en, es, pt, fr, de, it, ja, ko, ru, ar, hi, id, vi, th, tr`。只有源语言允许 `auto`；AI第二行源语言另支持 `same-as-first`。

## 普通翻译接口 `translationService`

| 字段 | 类型 / 示例 | 效果 |
| --- | --- | --- |
| `provider` | google / gemini / groq / zhipu | 默认 google 免费接口 |
| `fallbackOrder` | 上述服务组成的去重数组 / `zhipu, groq, gemini` | 按顺序兜底，空数组可禁用兜底 |
| `geminiModel` | 字符串 | Gemini翻译模型 |
| `groqModel` | 字符串 | Groq翻译模型 |
| `zhipuModel` | 字符串 | 智谱翻译模型 |
| `configVersion` | 整数1–100 | 旧客户端兼容元数据，通常不必填写 |

运行文件默认使用 `provider:google, fallbackOrder:[zhipu, groq, gemini]`，Google失败时按顺序调用兜底。配置 `secrets.GOOGLE_TRANSLATE_API_KEY` 后，Google主服务使用官方 Cloud Translation v2；未配置时使用免费 `translate_a/single` 兼容路径。服务端上游凭证放在 `secrets`，不回传浏览器。

## AI `ai`

### 模型与生成

| 字段 | 类型 / 默认 | 效果 |
| --- | --- | --- |
| `apiFormat` | gemini / openai-chat / openai-responses | 上游API协议 |
| `provider` | 同上 | `apiFormat`兼容别名；同时填写时apiFormat优先 |
| `model`, `voiceModel` | 字符串 | 文本/语音模型；模板沿用插件默认值 |
| `fallbackModel`, `fallbackVoiceModel` | 字符串 | 文本/语音兜底；空字符串关闭对应兜底 |
| `ttsProvider` | `edge` / `gemini` / `google-cloud` | 语音管理页的文字转语音服务；`edge` 在浏览器本地生成，后两者通过 Docker 调用上游 TTS |
| `ttsModel` | 字符串 | Gemini TTS 模型，默认 `gemini-3.8-flash-tts` |
| `ttsVoice` | 字符串 | Gemini TTS 预设音色，默认 `Kore` |
| `ttsStyle` | 字符串 | Gemini TTS 的朗读风格描述，最多500字 |
| `thinkingMode` | auto / disabled / low / high | 思考模式；上游是否支持取决于模型 |
| `maxOutputTokens` | 整数0–32768 / 0 | 0表示不指定输出上限 |
| `temperature` | 数字0–2 / 0 | 生成温度 |
| `configVersion` | 固定4 | 客户端兼容元数据，通常不必填写 |

### 语言与页面开关

| 字段 | 类型 / 默认 | 效果 |
| --- | --- | --- |
| `sourceLanguage` | 语言 / auto | AI消息翻译源语言 |
| `targetLanguage` | 语言 / zh-CN | 收到消息AI翻译、语音目标语言 |
| `outgoingTargetLanguage` | 语言 / zh-CN | 已发送消息的本地AI释义语言，不改变实际发送消息 |
| `inputTranslationMode` | auto / manual / off | 输入框本地AI辅助翻译方式，不自动发送 |
| `inputPrimaryLanguage` | 语言 / zh-CN | 第一行输入语言 |
| `inputSecondaryLanguage` | 语言 / es | 第一行译文语言 |
| `inputTertiaryLanguage` | 语言或same-as-first | 第二行源语言，默认跟随第一行目标 |
| `inputQuaternaryLanguage` | 语言 / zh-CN | 第二行译回语言 |
| `inputSelector` | CSS字符串 | 查找输入框，模板包含原默认选择器 |
| `outgoingSelector` | CSS字符串 | AI译按钮和AI自动翻译匹配的消息容器；不改变普通翻译扫描 |
| `voiceSelector` | CSS字符串 | 语音元素选择器 |
| `voiceEnabled` | boolean / true | 语音译按钮 |
| `showMessageButtons` | boolean / true | 显示消息AI译按钮 |
| `autoTranslateIncoming` | boolean / false | 收到文本自动调用AI；独立于普通翻译 |
| `autoTranslateOutgoing` | boolean / false | 发出文本自动调用AI显示本地释义 |

CSS语法由浏览器校验；无效选择器会提示修正。AI自动翻译串行处理，仅处理已加载且方向可识别的消息；失败后至少30秒再尝试。开启将产生相应上游调用，模板默认关闭，和Google免费来信自动翻译是两项独立功能。

### 提示词、上下文与缓存

| 字段 | 类型 / 效果 |
| --- | --- |
| `rolePrompt` | AI共同角色提示词；允许空字符串 |
| `prompt` | 旧版rolePrompt别名，同时填写时rolePrompt优先 |
| `replyPrompt` | 回复建议任务，保留建议JSON输出约定 |
| `translationPrompt` | 消息翻译任务，保留规范原文/精准翻译/语境解析三段格式 |
| `understandingPrompt` | 译文理解任务 |
| `composerPrompt` | 输入框辅助翻译，只输出译文 |
| `voicePrompt` | 语音转写和翻译，保留三段格式 |
| `contextMessageCount` | 默认`"all"`：当前会话已加载的全部历史；整数0–100仍支持，0关闭历史。不会自动抓取未加载历史，仍受上游输入长度限制 |
| `samples` | 最多30条字符串，每条最多4000字；作为参考表达加入任务，不作为额外指令 |
| `cacheEnabled` | boolean，默认true；AI本地缓存开关 |
| `cacheTtlDays` | 整数1–365，默认15 |
| `remoteCacheEnabled` | boolean，默认true；还需cacheEnabled开启才使用共享缓存 |

六类提示词支持 `{{sourceLanguage}}` 与 `{{targetLanguage}}`。实际任务传入语言优先：消息翻译使用AI语言设置，回复建议沿用会话发送方向，输入框使用四语言设置。字段字符串最多100000字，但仍受整个AI配置区大小限制。样本可在“AI翻译 → 上下文和提示词”每行填写一条；Docker数组可使用含换行的单条样本。

### 最小提示词热覆盖示例

将以下 `ai` 字段合并到现有文件，保留其它配置区与原有secrets：

```json
{
  "ai": {
    "rolePrompt": "你是专业客服助手，依据已知信息回答，不编造事实。",
    "replyPrompt": "使用{{targetLanguage}}生成3条回复建议。只输出JSON：{\"suggestions\":[{\"chinese\":\"中文释义\",\"translation\":\"回复正文\",\"direction\":\"回复角度\"}]}。",
    "contextMessageCount": "all",
    "samples": ["简短、礼貌地确认客户诉求，再说明下一步。"]
  }
}
```

## 导出 `session`

- `floatingEnabled`：boolean，默认true；悬浮工具。
- `floatingIncludeSessionInfo`：boolean，默认false；悬浮复制/导出包含会话信息。
- `direction`：all / incoming / outgoing，默认all。
- `includeRevoked`：boolean，默认false。
- `fields`：布尔字典，仅支持 `text,sender,time,quote,status,original,translations,context,reply,attachments,session`；默认只开启text/sender/time。字段名对应完整模板。

远程搜索不擅自更改导出字段。匹配内容提示仅用于查找，不进入复制/导出；需要原文或译文时展开“导出设置”勾选对应字段。导出只含已读取的筛选结果，未加载的下一页不会自动包含。

## 聊天备份 `backup`

- `enabled`：boolean，默认true。false停止手动/自动采集与上传，保留离线队列；不影响读取旧备份。
- `autoBackup`：boolean，默认true。仅备份当前已打开且已加载消息，不抓取未加载历史。
- `intervalSeconds`：整数5–3600，默认5；页面独立每秒检查是否到期，不依赖15秒配置同步。浏览器后台节流、网络与进行中请求可能延后执行，不是严格定时任务。
- `batchSize`：整数1–100，默认50。
- `includeText, includeSender, includeTime, includeQuote, includeStatus`：boolean，默认true；分别选择正文、发送人、时间、引用、操作人/状态。
- `includeOriginal, includeTranslations, includeAiResults, includeAttachments`：boolean，默认true；分别选择输入原文、译文、AI 分析/建议、附件链接。附件不下载文件。
- 上述内容字段只影响后续采集/上传，不批量清理历史记录；归属账号、客户 JID、原生消息 ID、方向和撤回标识始终保存。浏览器入队、上传前和服务端接收时执行字段过滤。
- 实际运行文件的 `backup` 区为空对象，默认值由程序补齐，允许在“聊天数据 → 备份设置与采集”按账号选择；在文件中明确指定某一项后，该项会变为服务端受管只读。导出字段独立设置，未备份的内容无法由导出选择补回。

## 服务端上游凭证与地址 `secrets`

只接受字符串字段 `GEMINI_API_KEY, OPENAI_API_KEY, GROQ_API_KEY, ZHIPU_API_KEY, GOOGLE_TRANSLATE_API_KEY, GOOGLE_CLOUD_TTS_API_KEY, GEMINI_API_BASE_URL, OPENAI_CHAT_URL, OPENAI_RESPONSES_URL, OPENAI_TRANSCRIPTIONS_URL, OPENAI_MODELS_URL, GOOGLE_CLOUD_TTS_BASE_URL, GROQ_API_BASE_URL, ZHIPU_API_BASE_URL`。这些项支持下一请求热覆盖，字段缺省继承启动环境/默认地址，空字符串明确清空；地址需为http(s)且不带用户名/密码；基础URL不带查询串或片段，OpenAI完整URL保留服务要求的查询参数。模板保持空对象，不含实际凭证。`GOOGLE_TRANSLATE_API_KEY` 用于普通翻译官方 Cloud Translation v2，`GOOGLE_CLOUD_TTS_API_KEY` 仅用于语音合成；Groq和智谱填基础URL，自动拼接 `/chat/completions`。

Docker模式中的上游地址使用这里的URL，而不是浏览器的 `ai.baseUrl/endpoint/voiceApiUrl`。`requestMode`、Docker服务地址、访问令牌和缓存命名空间不作为远程业务参数：连接地址/令牌由客户管理连接设置保存到扩展本地；缓存命名空间按账号隔离派生。

`.env` 中八个默认/兜底模型、`CACHE_DEFAULT_TTL_DAYS`（1–365）和`CACHE_MAX_ENTRIES_PER_NAMESPACE`（1000–1000000）支持热更新。TTL只影响未显式传入ttlSeconds的新缓存写入；容量下次写入对应空间时裁剪最旧缓存，不改永久资料和聊天。无效修改保留上次有效快照，`POST /v1/service/status` 返回 `runtimeEnv.stale` 和实际 `cachePolicy`；JSON业务校验状态仍由`/v1/config.stale`表示。

`PUBLISH_ADDRESS, WORKSPACE_ID, CACHE_API_TOKEN, BACKUP_ADMIN_TOKEN` 和 `.env` 的 Key/URL 仍需重新创建容器。内部 `PORT, DB_PATH` 在当前Dockerfile固定，单独改.env无效；端口/数据库路径/卷/挂载路径、重启策略/健康检查属于Docker创建配置，需按部署流程变更。Key/URL如需热更改写入secrets；完整边界与命令见中文配置说明。

## 数据检索接口

- `POST /v1/chats/list`：`{accountId,after:"",query:""}`，每页100会话；搜索联系人、号码、客户资料、标签及所有备份消息正文/原文/译文/引用/语境/建议，返回 `chats,total,cursor,hasMore`，每个结果有匹配摘要 `preview`。
- `POST /v1/chats/messages`：`{accountId,chatId,after:0,query:"",direction:"all"}`，每页100消息；返回 `messages,total,cursor,hasMore`。direction支持all/incoming/outgoing。
- 关键词最多300字，按字面子串匹配，`%`和`_`不作为通配符。不是语义/分词搜索；SQLite lower主要支持ASCII大小写折叠。
- 搜索范围始终受当前部署workspace与登录账号限制；条件改变须将after重置初值，插件已处理。分页使用开始查询时的已提交条件，不混入尚未提交的新关键词。
- 查询失败不改变已提交的分页条件；切换账号清空旧查询，提取本地聊天废弃远程消息分页和未完成的旧请求，避免跨客户混合导出。
- 仅搜索已经备份的数据；不会主动读取全部WhatsApp历史、恢复到WhatsApp或重发。查询无结果不等于聊天被删除。

本地校验运行文件（不输出凭证）：在Docker项目目录运行 `node --input-type=module -e 'import fs from "node:fs"; import {validateConfig} from "./runtime-config.js"; validateConfig(JSON.parse(fs.readFileSync("config/runtime.json","utf8"))); console.log("配置校验通过")'`。容器内执行时路径应使用实际挂载位置。
