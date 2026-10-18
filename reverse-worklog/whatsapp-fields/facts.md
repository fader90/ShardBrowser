# Facts

## Confirmed

- [F001] 当前分析复用 2026-10-12 包的既有解压与扫描结果；其联系人 `contactHash` / `pnContactHash` 是 4 字符短值，与样本第六列不同。
  - Source: `phase-status.md`; `/tmp/wa-ldb-dump.txt`; `/tmp/wa-js/4.js`
  - Verified: 前序分析已验证
  - Notes: 不重复解压或扫描相同输入。

- [F002] 参考 TXT 第六列为 Base64 表示，解码长度为 20 字节。
  - Source: `/Users/macbock/Downloads/墨西哥商业真机满月老号13_13_1_1008224542_20261008224542179147074237261.txt`
  - Verified: 前序分析已验证
  - Notes: 本记录不保存该值。

- [F003] `/Users/macbock/Downloads/全参个人数量3.txt` 包含 3 条 JSON 对象记录，每条有 27 个字段。
  - Source: `/Users/macbock/Downloads/全参个人数量3.txt`
  - Verified: 2026-10-13 结构化解析；仅输出字段名、类型和长度
  - Notes: 不复述或复制对象字段值。

- [F004] 全参文件包含 `phone`、`in`、`jid`、`clientStaticPublicKey`、`clientStaticPrivateKey`、`identityPublicKey`、`identityPrivateKey`、`registrationID` 及 `signPreKey*` 等字段。
  - Source: `/Users/macbock/Downloads/全参个人数量3.txt`
  - Verified: 2026-10-13 字段名检查
  - Notes: 字段名仅用于结构映射；私钥值不写入工作记录。

- [F005] 全参文件中 `clientStaticPublicKey` 与 `clientStaticPrivateKey` 均为 32 字节 Base64 解码结果；`identityPublicKey` 为 33 字节、`identityPrivateKey` 为 32 字节；预密钥签名为 64 字节。
  - Source: `/Users/macbock/Downloads/全参个人数量3.txt`
  - Verified: 2026-10-13 仅计算编码长度与解码长度
  - Notes: 未读取、记录或展示密钥原值。

- [F006] 三条全参记录均没有名为 `hash` 的字段，也没有解码长度为 20 字节的 Base64 字符串；`registrationID` 的类型为数字。
  - Source: `/Users/macbock/Downloads/全参个人数量3.txt`
  - Verified: 2026-10-13 字段名、类型与编码长度检查
  - Notes: 可排除 `registrationID` 作为第六列的直接同值字段；不能排除未知的派生关系。

- [F007] 前序分析将静态密钥对关联到 `WANoiseInfo.staticKeyPair`，将身份密钥对关联到注册身份密钥字段；IndexedDB 中对应的注册私钥材料为加密状态。
  - Source: `/tmp/wa-js/4.js`; `/tmp/wa-js/6.js`; `/tmp/wa-js/7.js`; `/tmp/wa-ldb-dump.txt`; `phase-status.md`
  - Verified: 前序静态分析已确认
  - Notes: 这里只记录来源和加密状态，不记录解密或导出方式。

- [F008] 当前 `ShardX/ShardBrowser` 源码中未检出 `wsChannel.Channel`、六字段变量名或全参 JSON 中的密钥字段名。
  - Source: 当前工作目录的 TypeScript、TSX、JavaScript、Rust、Go、HTML 源文件；检索排除 ZIP 与 `node_modules`
  - Verified: 2026-10-13 限定范围检索
  - Notes: 这是对当前工作目录的检索结论，不代表其他目录或未提供的导出器中不存在实现。

- [F009] 同目录 Windows 启动器为 PE32+ x86-64 GUI 程序；对其可见字符串做完整标识检索，未命中 `wsChannel`、密钥字段名或 `registrationID`。macOS DMG 为压缩 UDIF/HFS 镜像；只读挂载后检查其中 ARM64 主程序，目标标识未命中，程序未运行且镜像已卸载。
  - Source: `/Users/macbock/Downloads/ShardX/ShardX-Launcher-portable-win-x64.exe`; `/Users/macbock/Downloads/ShardX/ShardX.Launcher_2.0.3_aarch64.dmg`
  - Verified: 2026-10-13 `file`、边界限定字符串检索、只读挂载后检查 DMG 内 ARM64 主程序字符串、`hdiutil imageinfo`
  - Notes: Windows 字符串宽泛检索中的 `windowsChannel` 是子串误报；DMG 主程序字符串也未命中目标标识。本轮未运行二进制。

- [F010] 公开逆向资料 `technocode/RE-WA` 将注册参数 `id` 描述为 20 字节随机 identity/recovery token，并说明其加密存储于设备；该资料将其与数值型 Libsignal `registration id` 分开列出。
  - Source: [`technocode/RE-WA` README.md](https://github.com/technocode/RE-WA)，“Check if number was already registered”与“Recovery token”章节（2026-10-13 检索）
  - Verified: 资料页面原文核对
  - Notes: 这是描述历史移动端流程的第三方逆向资料，不能单独证明 WhatsApp Web 样本导出器的第六列就是此字段；只记录语义与长度，不记录恢复 token 或获取方法。
