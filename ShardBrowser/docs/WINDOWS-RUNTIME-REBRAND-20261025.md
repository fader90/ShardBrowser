# Windows 内核安装回滚与重复下载（2026-10-25）

## 根因

用户报错：

```text
engine update failed; previous engine restored:
Windows browser welcome page was not rebranded
```

下载已完成，失败发生在 `brand_browser::verify_windows_display_resources`。当前 CDN 的 Windows Chromium 156.0.8078.48 将内置起始页标题改成了 `<title>ShardBrowser</title>`，而 `replace_welcome` 只接受旧 `<title>ShardX Browser</title>`。因此没有写入 niuniu 欢迎页，校验失败，`runtime::install_staged_engine` 恢复旧内核与标记。下一次启动仍不满足安装条件，于是重新下载。

这不是 CDN 文件被删除，也不是旧安装包清理删除了运行目录。远端返回 HTTP 200，Content-Length 为 208,850,009 bytes（界面约 199.2 MB）；ETag `894255f8e59920f3684f75ca8bb62968-25` 与上游 `runtime.json` 一致。

## 最小修复

- `src-tauri/src/brand_browser.rs`：明确兼容上述两个已知标题，不放宽为任意 HTML 页面。
- 保留完整 HTML、NUL 结尾、同一字符串边界和容量检查；保留 Windows 安装后校验及失败回滚，不跨常量覆盖，也不绕过校验。
- 新增当前 ShardBrowser 起始页的回归，验证前后相邻常量不变、文件长度不变及重复处理幂等；另新增无关完整 HTML 不被替换的回归。
- 无需升级品牌标记：旧版已成功完成的欢迎页输出没有变化，不为这些安装额外触发一次下载。

## 实际验证

从 CDN 下载的隔离测试 ZIP：SHA-256 `f659c68ac97d13c84ce7124e48dd551f442e70e59141ac66eef4a3dae95c0012`。原始 `chrome.dll` 为 351,215,104 bytes，SHA-256 `b5e476def38eada80fdaae2bd574d905eb77ccad2f177a7558706f6e5288fb84`。

使用既有 `rebrand_disposable_browser_bundle` 测试，输入该真实 DLL 的临时副本：

- 修改前：1 failed，复现与用户完全相同的 `Windows browser welcome page was not rebranded`。
- 修改后：1 passed，0 failed；仍执行原 Windows 欢迎页与窗口标题断言。
- 补丁后逐字节比对原 DLL：大小不变，改动仅发生于 `.rdata`（11,251 bytes）与 `.rsrc`（18 bytes）；`.text` 及其他所有区域逐字节一致。
- `cargo test --manifest-path src-tauri/Cargo.toml --lib brand_browser:: -- --nocapture`：11 passed，0 failed，1 ignored（真实内核测试另行显式运行）。
- `cargo test --manifest-path src-tauri/Cargo.toml --lib`：129 passed，0 failed，2 ignored（需外部样本/公网的已有测试）。
- `cargo check --manifest-path src-tauri/Cargo.toml --lib` 与 `git diff --check` 通过。

上述为 macOS 主机上的 Rust/PE 资源补丁验证，未执行 Windows 浏览器进程，不等同于 Windows 实机首次安装和再次启动验收。没有改动已安装应用、账号数据或 CDN。

## 后续打包的复核步骤

从 `ShardBrowser/` 运行；测试输入必须是新的临时副本，绝不能指向正在使用的浏览器内核：

```sh
WORK=$(mktemp -d /tmp/niuniu-windows-runtime-check.XXXXXX)
curl --fail --location --output "$WORK/ShardX-Windows.zip" \
  https://pub-e57a7c60f6934eb09a6600bf2fc59cdc.r2.dev/ShardX-Windows.zip
unzip -q "$WORK/ShardX-Windows.zip" ShardX-Windows/chrome.dll -d "$WORK/fixture"
NIUNIU_BROWSER_FIXTURE="$WORK/fixture/ShardX-Windows" \
  cargo test --manifest-path src-tauri/Cargo.toml --lib \
  brand_browser::tests::rebrand_disposable_browser_bundle -- --ignored --exact --nocapture
```

普通 EXE 构建/单元测试成功不代表与实时 CDN 内核兼容；修改内核品牌处理、上游内核包更新或出现首次安装故障时，需执行上述真实样本验证。Windows 实机再检查首次下载/安装成功，以及关闭后再次启动不重复下载。

修复需进入重新构建的 Windows EXE 才能生效，既有 2.1.13 已打包文件不包含本次改动。不要删除账号、运行目录或安装标记来处理这个错误；那不能修复旧 EXE 的标题匹配逻辑。
