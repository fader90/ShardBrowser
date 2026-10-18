# Goal

- Objective: 确认六字段导出格式中第六列（20 字节 Base64 字符串）的来源，同时记录前五列的非敏感字段映射。
- Success criteria:
  - 记录前五列在现有样本/参数文件中的字段名与可验证的结构特征。
  - 判断最新全参文件是否包含第六列本身或直接对应字段。
  - 对未确认来源明确列出所缺证据，不保存密钥原值。
- Out of scope: 不导出、解密、展示或复原账号私钥；不以猜测替代第六列来源证据。
- Primary battlefield: Protocol
- Target artifact: `/Users/macbock/Downloads/全参个人数量3.txt`
