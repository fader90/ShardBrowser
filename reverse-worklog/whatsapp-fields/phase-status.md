# Phase Status

- Current phase: Phase 3 — 已建立第六列强候选；等待导出器语义映射验证
- Current route: Protocol
- Completed:
  - 复用 2026-10-12 包的既有解压结果和联系人 hash 扫描结论。
  - 检查全参 JSON 的字段名、类型与编码长度；未打印或保存密钥值。
  - 在当前工作目录的选定源码类型中检索导出字段，无命中。
  - 基于全参 JSON 中的新字段名做公开精确检索，无命中；不据此推断绝对不存在。
  - 对同目录 Windows 启动器做可见字符串快筛，无精确标识命中；对 macOS DMG 做只读静态检查，未执行程序且已卸载镜像。
  - 只读挂载 macOS DMG 检查其 ARM64 主程序字符串，无目标标识命中；已卸载镜像，未执行程序。
  - 公开历史移动端协议资料 `technocode/RE-WA` 将 20 字节参数 `id` 描述为 identity/recovery token；长度相符，列为强候选，但不作为 WhatsApp Web 导出器的已证实映射。
  - 已将第 1–5 列的非敏感字段定位方法补入 `field-methods.md`。
  - 已建立 `goal.md`、`facts.md`、`open-questions.md` 与 `field-methods.md`。
- Blocked: 尚无导出器代码/说明或脱敏字段映射，无法确认第六列是否原样对应注册参数 `id`；全参文件不含该项。
- Next entry: 获取导出器对第六列的字段名/类型/映射说明，核对是否原样对应 20 字节 `id`；仅接受脱敏映射，不提取、解密或展示恢复 token/私钥。
- Retry count: 全参 JSON 结构核验 0；当前工作目录源码检索 1；启动器静态快筛 1；公开精确搜索 2（首次无命中，第二次发现 20 字节候选）；已排除的联系人 hash 路线不再重试

## 证据位置

- 最新包：`/Users/macbock/Downloads/ShardX/shardx-workspace-2026-10-12.zip`
- 已解压目录：`/tmp/shardx-wa-latest.LGIA2d`
- IndexedDB dump：`/tmp/wa-ldb-dump.txt`
- WhatsApp Web bundle：`/tmp/wa-js/4.js`、`/tmp/wa-js/6.js`、`/tmp/wa-js/7.js`
- 全参文件：`/Users/macbock/Downloads/全参个人数量3.txt`
- 六字段参考 TXT：`/Users/macbock/Downloads/墨西哥商业真机满月老号13_13_1_1008224542_20261008224542179147074237261.txt`
