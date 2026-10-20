#!/usr/bin/env python3
"""Build the current extension ZIP and a directly loadable extension folder."""
import hashlib
import json
import argparse
import re
import zipfile
import io
import time
from pathlib import Path

root = Path(__file__).resolve().parent.parent
workspace = root.parent
manifest = json.loads((root / "manifest.json").read_text())
version = manifest["version"]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--output-dir", type=Path, help="覆盖默认正式归档中的扩展分类目录")
args = parser.parse_args()

for rel, symbol in [("background.js", "BACKGROUND_VERSION"), ("content.js", "ASSISTANT_VERSION")]:
    source = (root / rel).read_text()
    match = re.search(rf"\bconst {symbol} = \"([^\"]+)\"", source)
    if not match or match.group(1) != version:
        raise SystemExit(f"manifest.json 与 {rel} 的版本不一致，停止打包。")

files = [
    "README.md",
    "audio-codec.js",
    "background.js",
    "chat-export-floating.css",
    "chat-export-floating.js",
    "chat-export.js",
    "content.js",
    "edge-tts-vendor.js",
    "edge-tts.js",
    "floating-tools.js",
    "lame.min.js",
    "lamejs-LICENSE.txt",
    "manifest.json",
    "page-bridge.js",
    "sync-background.js",
    "sync-client.js",
    "voice-manager.js",
]
contents = {}
for rel in files:
    source = root / rel
    if source.is_symlink() or not source.is_file():
        raise SystemExit(f"打包文件无效：{rel}")
    contents[rel] = source.read_bytes()

dist = args.output_dir or workspace / "artifacts/archive" / "current/packages/extension"
dist.mkdir(parents=True, exist_ok=True)
output = dist / f"niuniu-extension-{version}.zip"
unpacked = dist / "niuniu-extension"
buffer = io.BytesIO()
with zipfile.ZipFile(buffer, "w") as archive:
    for rel, data in sorted(contents.items()):
        info = zipfile.ZipInfo(f"niuniu-extension/{rel}", (2020, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)

with zipfile.ZipFile(buffer) as archive:
    if archive.testzip():
        raise SystemExit("ZIP 完整性验证失败。")
    expected = {f"niuniu-extension/{rel}" for rel in contents}
    if set(archive.namelist()) != expected:
        raise SystemExit("ZIP 文件清单与当前插件白名单不一致。")
    for rel, data in contents.items():
        if archive.read(f"niuniu-extension/{rel}") != data:
            raise SystemExit(f"打包内容不一致：{rel}")

history = workspace / ".artifacts-archive" / "package-versions" / str(time.time_ns()) / "extension"
previous = list(dist.glob("niuniu-extension-*.zip"))
previous_readme = dist / "README.md"
previous_unpacked = dist / "niuniu-extension"
if previous_readme.is_file():
    history.mkdir(parents=True, exist_ok=True)
    previous_readme.replace(history / previous_readme.name)
for item in previous:
    history.mkdir(parents=True, exist_ok=True)
    item.replace(history / item.name)
    sidecar = item.with_suffix(".zip.sha256")
    if sidecar.is_file():
        sidecar.replace(history / sidecar.name)
if previous_unpacked.is_dir():
    history.mkdir(parents=True, exist_ok=True)
    previous_unpacked.replace(history / previous_unpacked.name)
output.write_bytes(buffer.getvalue())
digest = hashlib.sha256(output.read_bytes()).hexdigest()
output.with_suffix(".zip.sha256").write_text(f"{digest}  {output.name}\n")
unpacked.mkdir()
for rel, data in contents.items():
    (unpacked / rel).write_bytes(data)
if not (unpacked / "manifest.json").is_file() or json.loads((unpacked / "manifest.json").read_text())["version"] != version:
    raise SystemExit("可直接加载目录缺少根目录 manifest.json 或版本不一致。")
for rel, data in contents.items():
    if (unpacked / rel).read_bytes() != data:
        raise SystemExit(f"可直接加载目录内容不一致：{rel}")
package_readme = f'''# 浏览器扩展 {version}

直接加载目录：`niuniu-extension/`（`manifest.json` 位于目录根部，无需再解压）。

在 Chrome 打开 `chrome://extensions/`，开启“开发者模式”，点击“加载已解压的扩展程序”，选择本目录中的 `niuniu-extension/` 文件夹。Edge 可用相同步骤打开 `edge://extensions/`。

压缩包：`{output.name}`。从 ZIP 安装时，先解压，再选择解压后根目录下的 `niuniu-extension/` 文件夹；不要在扩展管理页选择 ZIP 文件本身。

另有本地 Docker 版副本：`niuniu-extension-local-docker/`，默认地址 `http://127.0.0.1:8787`，默认不带服务令牌；请填写本机 `.env` 的 `CACHE_API_TOKEN`。本地版 ZIP 为 `niuniu-extension-local-docker-{version}.zip`。两个版本为独立扩展设置，请只加载当前需要的版本。

正式目录保留最新 ZIP 与可直接加载目录。旧版 ZIP、说明和加载目录移入工作区外层 `.artifacts-archive/package-versions/`。

```sh
shasum -a 256 -c {output.name}.sha256
```
'''
(dist / "README.md").write_text(package_readme)
archive_root = dist.parents[1]
checksum_dir = archive_root / "checksums"
checksum_dir.mkdir(parents=True, exist_ok=True)
checksums = []
for package in sorted(item for item in (archive_root / "packages").rglob("*") if item.suffix.lower() in {".zip", ".dmg", ".exe"}):
    package_digest = hashlib.sha256(package.read_bytes()).hexdigest()
    checksums.append(f"{package_digest}  {package.relative_to(archive_root).as_posix()}")
(checksum_dir / "SHA256SUMS.txt").write_text("\n".join(checksums) + "\n")
print(f"已生成并逐文件校验：{output}")
print(f"已生成 Chrome/Edge 可直接加载目录：{unpacked}")
print(f"版本：{version}；文件数：{len(contents)}；大小：{output.stat().st_size} bytes")
print(f"SHA-256：{digest}")
