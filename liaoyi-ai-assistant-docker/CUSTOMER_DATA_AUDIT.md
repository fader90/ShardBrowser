# 客户资料完整性检查 · 2026-10-18

适用：Docker 1.6.11 / 插件 1.7.17。

该字段表在后续版本继续适用；自动触发时效和当前数据覆盖限制见REALTIME_BACKUP_AUDIT.md。

## 逐项对照

| 内容 | 插件保存与同步 | 8787展示位置 | 资料JSON / TXT导出 |
|---|---|---|---|
| 客户名 name | contact:<客户JID>，按工作空间和登录账号隔离 | 客户目录、详情标题及资料 | 客户名称字段 |
| 联系人备注 note | 保留多行；不受showNote显示开关影响保存 | 目录直接可见；详情完整显示 | 联系人备注字段 |
| 阶段 stage / 意向 intent | 按客户保存 | 目录与详情 | 对应独立字段 |
| 来源 source | 按客户保存 | 客户详情 | 来源字段 |
| 重点客户 important | 保留true和false | 目录星标、详情“是/否” | 重点客户字段，false也保留 |
| 已选标签 tagIds | 保存稳定标签ID，核对客户归属 | 目录已选标签、详情标签 | 标签字段；勾选身份时JSON同时附tagIds |
| 未选标签 | 标签库记录保留，不会因取消选择而删除 | 详情独立标签库显示“未选” | 标签库一并导出 |
| 标签名称、颜色、排序、custom | 独立tag记录含客户归属；旧标签按原绑定复制 | 按顺序展示，SVG色标直接显示真实颜色 | JSON保留属性，TXT逐项写颜色与排序 |
| 最近联系 lastContactAt | 已绑定客户的统计变化进入持久化同步队列 | 详情“最近联系（插件记录）” | 联系统计 / 资料时间字段 |
| 插件记录消息数 messageCount | 统计变化同步，0也保留 | 详情单独显示 | 联系统计字段；不与备份条数混用 |
| Docker已备份消息数 | 从当前工作空间、账号和客户的消息表计算 | 目录消息列、详情独立计数 | 联系统计字段附backupMessageCount |
| 插件资料更新时间 updatedAt | 保存原客户端时间 | 详情“插件资料更新时间” | 联系统计 / 资料时间字段 |
| 资料同步时间、版本 | 服务器记录更新时间及revision | 关联与同步信息 | 身份字段内association |
| 聊天备份更新时间 | 服务器聊天记录时间 | 关联与同步信息；目录取资料/聊天较新时间 | 身份字段内association |
| 客户显示设置 displayConfig | 8项已保存开关逐客户同步，包括false | 详情“客户显示设置（已保存）” | 独立选项，JSON布尔值 / TXT开启关闭 |
| workspace / account / chatJid / recordKey | 三元组关联，不按同名合并 | 所属账号、客户JID与关联信息 | 身份选项控制；取消后标签归属和文件名也不附带 |
| nameKey | 客户名检索索引，随资料保存 | 内部索引，不冒充客户业务字段 | 同时勾选客户名称与身份时保存在JSON |

客户显示设置的8项：showTags、showNote、showStage、showIntent、showSource、showStats、showImportant、floatingEnabled。后台显示的是已保存值；插件实际效果还受Docker受管配置影响。后台不会因关闭插件显示而隐藏已保存资料。

## 本轮补齐的问题

1. 最近联系、插件消息数和客户显示设置未在8787展示。
2. 联系统计自动变化后仅本地持有，没有立即进入远程同步队列。
3. 客户资料导出遗漏统计时间及显示设置；TXT标签缺少颜色和排序。
4. 标签颜色只放在提示中，目录没有显示已选标签。
5. 目录更新时间优先旧聊天时间，可能掩盖较新的资料更新。
6. 取消身份导出后，标签的customerKey和下载文件名仍可能包含客户标识。

## 数据范围

这里查阅与导出的是服务器已保存的数据。插件记录消息数来自插件已加载的会话，不等同于全部历史消息数；Docker备份条数从数据库单独统计。未同步的本地旧资料不会按同名强行归属，需要先绑定稳定客户JID。附件当前保存链接，不复制附件二进制，临时链接失效后无法凭空恢复文件。

## 验证入口

- 服务端：`node --test tests/*.test.js`（Node22、SQLite依赖；可用Docker运行）。
- 管理台：`node --test tests/admin-ui.test.cjs tests/admin-state.test.cjs`（jsdom）。
- 插件：`node --test tests/*.test.cjs`（在插件目录；jsdom）。
- 浏览器：`node tests/admin-browser.cjs`、`node tests/admin-flow-browser.cjs`（Chrome、playwright、Docker；ADMIN_TEST_IMAGE可指定镜像）。

测试使用独立虚构资料，包含跨账号隔离、错误跨客户标签引用过滤、离线入队恢复、第二客户端恢复、false/0、多行备注与导出字段排除，不连接生产服务。
