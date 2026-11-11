# Windows 10 浏览器提醒：排查与验收

本次目标是**被启动的浏览器窗口**，不是 niuniu 启动器图标。每个配置独立统计其 WhatsApp 未读数；同一配置的重复 WhatsApp 标签取最大值，避免重复累加。同一浏览器进程的多个窗口共享这个配置的未读数。

## 已确认的代码缺口

1. `background.js` 没有系统通知创建调用，也没有 `notifications` 权限。过去偶尔出现的右侧横幅来自 WhatsApp 自身，不是本扩展保证的一环。本次增加扩展系统通知，数字增加时提交横幅请求；同数心跳不重复提醒，归零清除旧通知，失败可重试。
2. 旧扩展在报告超过 120 秒后把未读从统计中排除。后台长时间节流、冻结或服务工作线程恢复时，真实未读可能被错误视为零。本次保留最后已知数，直到收到零、标签关闭或导航离开，并单独标记“报告较旧”，不冒充实时采集成功。
3. 内容脚本依赖页面定时器，启动参数未解除 Windows 后台计时/渲染/遮挡节流。本次增加对应参数，并由扩展报警器、浏览器标签标题变化事件补充采集；对 WhatsApp 标签设置 `autoDiscardable: false`。
4. 原生层只返回“至少一个窗口已成功”。本次分别统计窗口总数、最小化数、旧覆盖层清理成功/失败、当前代闪烁请求数与 HRESULT；只有全部枚举目标窗口的覆盖层清理接口成功时才返回 `applied=true`，十秒未更新的回执失效。接口成功仍不等同桌面横幅已经可见，或窗口图标绘制已经成功。
5. Windows 的 `FLASHW_TIMERNOFG` 在窗口进入前台时停止，不适合单独实现“前台数字闪烁”。本次增加窗口图标自身的六阶段数字闪烁，约 1.5 秒后固定保留数字；并行请求任务栏/标题栏系统闪烁，清零时停止。
6. Windows 10 开启小任务栏按钮时，系统会忽略 `SetOverlayIcon`。数字统一合成到浏览器窗口大小图标，作为唯一的数字绘制路径；合成始终保留已选择颜色的牛头品牌原图。此前同时绘制窗口图标数字和系统覆盖层数字，导致正常大小的任务栏按钮出现两个数字；现在 `SetOverlayIcon` 只传入 `NULL` 清理旧覆盖层，不再绘制第二份数字。前台数字闪烁、后台任务栏闪烁、最小化窗口更新和扩展系统通知保持原有路径，macOS 不受此修改影响。

> 最小化窗口通常仍有 `WS_VISIBLE`，因此旧代码的 `IsWindowVisible` 不是已证实的“最小化漏窗”根因。本次明确接纳 `IsIconic` 并统计最小化窗口。图标句柄缓存减少重复 GDI 分配，不能据此认定旧版的即时释放一定造成遗漏。

## Windows 角标位置与清晰度

未读数字位于图标内部右上角，只绘制一份。每个大小图标按实际角标尺寸生成数字，用四倍采样一次降采样，保留预乘透明度的平滑圆边，不再将固定 32 像素数字图二次缩小，也不再强制把半透明边缘变为不透明。牛头原图与已选颜色保持不变；一位、两位和 `99+` 分别使用适配字号。macOS 继续使用系统 Dock 角标。

本地像素测试覆盖 11 种角标尺寸的透明度、边界和采样数学；Windows 宿主另行检查真实 GDI 字体和合成图标位置。Windows 10 实际任务栏的显示效果仍需在目标系统验收。

## 仍须区分的外部因素

| 层级 | 可能性与定位依据 |
|---|---|
| WhatsApp 页面 | 登录失效、断网、页面结构/语言变化、侧边栏虚拟化、当前聊天立即标为已读。自检显示来源和最后报告时间；模拟通过不等于真实 WhatsApp 已验证。 |
| 浏览器生命周期 | 页面被冻结或丢弃、Windows 睡眠、节能策略、内存耗尽。自检显示标签的 `frozen/discarded`。后台参数和禁止自动丢弃不代表电脑睡眠时也能接收消息。 |
| 扩展 | 未加载、版本过旧、新权限未启用、服务工作线程恢复后状态失效。当前桥接版本 `1.2.0`，同时检查 `notifications/tabs` 权限和新资源是否嵌入。 |
| 启动器通信 | 主程序退出/重启、旧令牌、本地回环端口连接失败。自检单列本地服务状态，不归结为原生模块错误。 |
| 原生模块 | Windows 加载模块失败、进程提前退出、当前 PID 与回执不匹配、Explorer 重启、覆盖 API 错误。查看 `nativeReady/error/overlayFailed/overlayError` 和回执更新时间；失败会重新初始化任务栏 COM。 |
| Windows 10 任务栏 | 小按钮模式、分组、任务栏折叠、Explorer 重建。覆盖层是每组按钮而非每张预览缩略图，本次仍按配置设置独立 AppUserModelID，防止别的配置清零。 |
| Windows 10 通知 | 在“设置 → 系统 → 通知和操作”关闭浏览器通知/横幅，或者专注助手、全屏/游戏规则把横幅留在操作中心。`notifications.create` 被接受不是肉眼已看到横幅的证据，扩展不会强制改系统通知开关。 |
| 指纹库/引擎 | 仓库内指纹数据管理代码没有修改 Windows 任务栏 API，也没有在提醒扩展中按 UA 屏蔽 Windows 通知的分支。目前没有证据证明指纹库是根因；若标准 Chrome 与指纹引擎在相同条件下表现不同，继续检查引擎 `chrome.notifications` 实现、扩展策略、进程模型和通知注册。原生浏览器二进制不在本次源码改动中。 |

## 验收矩阵

在 Windows 10 上，分别开启 8、20 个独立配置；每组覆盖前台、后台遮挡、最小化以及小/大任务栏按钮模式。每个配置先从扩展图标打开“浏览器提醒自检”，使用五秒延迟发送模拟 3、+1、归零，并观察三条独立路径：

- 浏览器图标出现红色数字；增加时数字闪烁后保留；归零清除。
- 非前台任务栏收到系统闪烁；前台仍有图标自身的数字闪烁。
- 右侧系统通知弹窗请求被接受，观察横幅及操作中心实际记录。专注助手策略需同时记录。

自检应显示对应进程 PID、窗口总数/最小化数、旧覆盖层清理成功等于目标总数、失败为零，以及通知权限/最近一次请求结果。每个任务栏按钮应只有一份未读数字，增加后闪烁并稳定保留，归零后数字消失。某一个配置归零不得清除其他配置。关闭/恢复窗口、重启 Explorer、长时间后台及扩展工作线程重启后再重复。

### 自动验证命令

```sh
npm run test:notifications
cargo test --manifest-path src-tauri/Cargo.toml --lib browser_notifications::tests
cargo test --manifest-path src-tauri/Cargo.toml --lib embedded_extension_tests
```

在有 MSVC 开发环境和 Explorer 桌面的 Windows 测试机上，设置 `SHARDX_WINDOWS_NATIVE_TEST=1` 后执行 `npm run test:notifications`；测试宿主使用真实 HWND/GDI/任务栏 COM，创建 20 个窗口（10 个最小化），检查图标闪烁、稳定数字、清零。未设置该变量时只编译宿主，不声称完成 Windows 桌面视觉验证。Mac 可通过 `SHARDX_MINGW_CC` 交叉编译宿主，不能替代 Windows 执行。

当前本机验证：扩展单元/状态机、macOS 真实 AppKit 进程回归、Windows MinGW 编译及 Rust Windows 目标检查。Windows 10 桌面、真实 WhatsApp 消息和 20 个真实浏览器进程的端到端视觉验收仍待测试环境执行。

## 官方接口依据

- [Microsoft：SetOverlayIcon](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-itaskbarlist3-setoverlayicon)：小图标模式及每组按钮的覆盖语义。
- [Microsoft：FLASHWINFO](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-flashwinfo)：`FLASHW_TIMERNOFG` 进入前台即停止。
- [Chrome：notifications](https://developer.chrome.com/docs/extensions/reference/api/notifications)：通知权限、创建、清除和点击接口。
- [Chrome：tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs)：标题更新、自动丢弃和生命周期状态。
