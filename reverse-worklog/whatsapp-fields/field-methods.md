# 六字段结构与识别方法（脱敏）

## 适用证据

- 全参文件：`/Users/macbock/Downloads/全参个人数量3.txt`
- WhatsApp Web 包：`/Users/macbock/Downloads/ShardX/shardx-workspace-2026-10-12.zip`
- 已有解压目录与静态分析结果见同目录 `phase-status.md`。

这里只记录字段名、类型、长度、存储/来源线索和识别办法；不保存账号标识原值，不写私钥解密、导出或复原步骤。

## 六列映射

| 列 | 结构含义 | 当前字段线索 | 非敏感识别办法 | 结论 |
|---|---|---|---|---|
| 1 | 账号/手机号 | 全参对象中的 `phone`；关联标识还包括 `in`、`jid` | 仅比较字段类型、长度及本地样本是否一致；不把号码复制到记录 | 字段名有直接参考价值 |
| 2 | 静态公钥 | `clientStaticPublicKey`；前序代码线索为 `WANoiseInfo.staticKeyPair` 的公钥侧 | 检查字段是否存在及 Base64 解码长度 | 与 `staticPubKey` 的命名/来源相符 |
| 3 | 静态私钥 | `clientStaticPrivateKey`；前序代码线索为同一静态密钥对的私钥侧 | 只确认字段存在、编码长度和来源，不读取或输出值 | 属于敏感凭据字段 |
| 4 | 身份/消息公钥 | `identityPublicKey`；注册身份密钥对公钥侧 | 检查字段名与公钥编码长度 | 与 `identityPubKey` 的语义相符 |
| 5 | 身份/消息私钥 | `identityPrivateKey`；IndexedDB 注册材料中的私钥对应项为加密状态 | 只确认字段名、编码长度及加密状态，不解密或导出 | 属于敏感凭据字段 |
| 6 | 号码 ID / 导出器称 `hash` | 公开逆向资料中的注册参数 `id`（identity/recovery token）为 20 字节；全参 JSON 中未见该字段 | 只比较来源语义、编码长度与字段名；不提取或恢复 token | 强候选，但尚未证明导出器第六列就是该 `id` |

## 第 1–5 列的字段定位方法

对已提供的全参 JSON，按字段名定位，不需要从 IndexedDB 重新提取：

1. 账号列：查看对象的 `phone` 属性；`jid`、`in` 仅作关联标识，不自动视为同一格式。
2. 静态公钥列：对应 `clientStaticPublicKey`。
3. 静态私钥列：对应 `clientStaticPrivateKey`；只确认属性存在及长度，不复制其值。
4. 身份/消息公钥列：对应 `identityPublicKey`。
5. 身份/消息私钥列：对应 `identityPrivateKey`；只确认属性存在及长度，不复制其值。

结构校验只记录 JSON 属性名、值类型、Base64 解码长度及对象间的一致性。若需确认与六列 TXT 是否为同一记录，只做本地相等性判断并只保存布尔结果，不将手机号或密钥值写入日志。

对 WhatsApp Web 存储的来源定位，复用已完成的静态分析结果：静态密钥对与 `WANoiseInfo.staticKeyPair` 关联；身份密钥对与注册身份密钥字段关联。IndexedDB 中相应注册材料保持加密状态。此处仅记录字段/来源，不提供从存储中解密或导出私钥的方法。

## 全参文件的结构指纹

- 3 条 JSON 对象记录，每条 27 个字段。
- 静态密钥字段名为 `clientStaticPublicKey` / `clientStaticPrivateKey`。
- 身份密钥字段名为 `identityPublicKey` / `identityPrivateKey`。
- 另外含 `signPreKeyID`、`signPreKeyPublicKey`、`signPreKeyPrivateKey`、`signPreKeySignature` 和数字型 `registrationID`。
- 全参对象中没有 20 字节 Base64 候选。因此它能帮助确认前五列的字段命名，但不能直接给出第六列。

## 第六列候选与限制

- 公开逆向资料 [`technocode/RE-WA`](https://github.com/technocode/RE-WA) 的 “Check if number was already registered” 章节记载：注册参数 `id` 是 20 字节随机 identity/recovery token，并加密存储在设备上；它与数值型 Libsignal `registration id` 是不同字段。
- 参考 TXT 第六列解码长度也是 20 字节，因此 `id` 是目前最吻合的语义候选；但该资料描述的是历史移动端注册流程，而当前主要输入是 WhatsApp Web 数据，长度相同不能证明两者相同，也不能确认第三方导出器没有转换/封装。
- 这意味着第六列不应先验叫作“hash”：现有证据更支持“独立的恢复标识/凭据”，而不是由前五列确定性计算出的普通摘要。
- 全参文件没有 `id` / recovery-token 字段；它不能直接补出第六列。
- 该候选属于敏感恢复凭据。本记录不提供定位其本地存储位置、解密、导出或用于恢复会话的步骤。

- WhatsApp Web `contactHash` / `pnContactHash`：已见值为 4 字符短值，与 20 字节解码长度不符。
- `registrationID`：数值类型，不是同一表示；公开资料也将 `registration id` 与 `id` recovery token 分开列出。

## 私钥相关记录边界

私钥在分析记录中只以字段名和长度表示。不要将其明文、完整 Base64 值、解密密钥或可复原账号凭据的步骤写入该目录。
