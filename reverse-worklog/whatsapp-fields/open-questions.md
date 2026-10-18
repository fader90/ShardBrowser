# Open Questions

- [Q001] 六字段导出器的第六列是否原样对应 WhatsApp 注册参数 `id`（20 字节 identity/recovery token），还是经过转换/封装？
  - Why unresolved: 第六列与公开逆向资料所述 `id` 长度吻合，但该资料描述历史移动端注册流程，而现有主样本来自 WhatsApp Web；没有导出器实现或脱敏字段映射证据，全参文件中也没有 `id` 字段。该 token 属于敏感恢复凭据。
  - Next evidence needed: 导出器代码/字段说明，或供应方提供的脱敏字段映射（只需字段名、类型、长度、是否原样映射；不得包含 token 值、私钥或恢复步骤）。
