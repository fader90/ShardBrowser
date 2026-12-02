# niuniu 文档导航

## 目录与交付入口

- [工作区说明](../README.md)：各业务目录与开发入口。
- [artifacts 目录说明](artifacts-guide.md)：当前本地文件、源码快照、验证记录及发布输出位置。
- [分支与交付导航](../BRANCHES.md)：分支职责与历史交付说明。
- [桌面打包说明](../ShardBrowser/docs/PACKAGING.md)：桌面打包流程。

## 单窗口工作台

- [工作台方案](single-window-workspace-proposal.md)：布局与交互设计。
- [差距审查](single-window-gap-review-2026-11-26.md)：方案与已有实现之间的差距。
- [实施与验证说明](single-window-implementation-2026-11-27.md)：实现状态、打包输入与待验收项。
- [演示页面](single-window-demo.html)：浏览器演示入口；模板、样式和脚本位于本目录的 `single-window-demo*` 文件，模型位于 `single-window-model.mjs`，构建入口为 `build-single-window-demo.mjs`。
- [模型测试](tests/single-window-model.test.mjs)：演示模型的行为验证。

## 调研与历史验证

- [社交平台调研](social-platform-research.md)。
- [早期演示验证记录](single-window-validation/VERIFICATION.txt)及[布局验证记录](single-window-layout-validation/VERIFICATION.txt)：对应阶段的补丁、基线与回退材料放在同级目录。
- 完整单窗口实施的本地归档位置见 [artifacts 目录说明](artifacts-guide.md)；本地归档由 Git 忽略，不随源码检出自动出现。

文档中的日期和版本对应各自记录的实施阶段；当前交付情况应结合对应验证记录及实际发布清单确认。

当前版本与交付位置以 [当前交付说明](native-windowless-preview.md) 和 [产物目录](artifacts-guide.md) 为准。
