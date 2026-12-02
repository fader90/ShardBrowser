# 单窗口工作台：运行与迁移

说明更新：2026-12-02。应用名称为 **Niu-MōuMōu**，当前桌面发布版本 **2.1.68**，插件版本标识 **1.8.5**。不同平台的构建时间及修复内容存在差异，以 [当前产物说明](artifacts-guide.md) 和各包构建来源为准。

## 运行架构

每个账号保留独立 Chromium 进程、数据目录、指纹、代理和扩展。macOS 使用原生合成层桥接，Windows 使用真实 HWND 子窗口承载；网页不是截图流或普通 WebView。固定内核为 Chromium 158.0.8127.36 / build 4；Windows 详细说明见 [Windows 工作台](windows-native-workspace.md)。

## 配置迁移

浏览器列表支持“导出所选 ZIP”和“导入配置 ZIP”。导出前关闭参与迁移的浏览器以写回数据；其他档案不参与本次迁移。ZIP 包含所选配置、必要依赖、浏览数据和可迁移 Cookie，不包含缓存。

导入先校验摘要与范围；覆盖已有同 ID 配置需要确认，并生成备份。完整工作区恢复与单配置导入分开。不同系统的用户数据和系统加密凭证不应直接互换。

## 插件与数据兼容

当前发布保留 local-9000 插件 1.8.5。Windows 包中的脚本另有后续性能修复；独立插件 ZIP 保留原始输入，版本号相同不保证文件一致。完整依据见各平台构建来源。

应用显示名称改变不意味着数据目录改变；现有 `com.niuniu.launcher.singlewindow` 标识及 `niuniu-single-window` 数据目录保持兼容。旧聊天合并与恢复参见 [操作记录](local-9000-旧聊天备份合并与恢复记录-2026-12-02.md)，其中历史状态与当前可用性已分别标注。

## 交付与验收依据

- [当前包与验证记录导航](../artifacts/current/README.md)。
- [双端打包记录](../artifacts/history/2026-12-02/rebuild-2.1.68-plugin-1.8.5-20261202/VERIFICATION.txt)。
- [后续 Windows 聊天滚动修复记录](../artifacts/history/2026-12-02/n100-chat-scroll-15-20261202/VERIFICATION.txt)。

本页是使用导航；整理目录并不等于重新完成 Windows/N100 实机、真实账号或远程服务验收。
