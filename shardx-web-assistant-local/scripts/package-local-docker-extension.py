#!/usr/bin/env python3
"""Create an isolated, directly loadable extension copy for localhost Docker."""
import argparse
import hashlib
import io
import json
import time
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
workspace = root.parent
version = json.loads((root / "manifest.json").read_text())["version"]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--output-dir", type=Path, help="override the fixed extension delivery directory")
args = parser.parse_args()

files = [
    "README.md", "audio-codec.js", "background.js", "chat-export-floating.css",
    "chat-export-floating.js", "chat-export.js", "content.js", "edge-tts-vendor.js",
    "edge-tts.js", "floating-tools.js", "lame.min.js", "lamejs-LICENSE.txt",
    "manifest.json", "page-bridge.js", "sync-background.js", "sync-client.js", "voice-manager.js",
]
remote_url = "https://browser.88honpay.com"
local_url = "http://127.0.0.1:8999"
remote_token = "944dac6d-e9b5-40c0-bb21-2b3bb9975b28"
contents = {}
for rel in files:
    source = root / rel
    if source.is_symlink() or not source.is_file():
        raise SystemExit(f"源文件无效：{rel}")
    data = source.read_bytes()
    if rel in {"background.js", "content.js", "sync-background.js"}:
        text = data.decode("utf-8")
        if text.count(remote_url) != 1 or text.count(remote_token) != 1:
            raise SystemExit(f"{rel} 的远程默认值不符合预期，停止生成本地副本。")
        text = text.replace(remote_url, local_url).replace(remote_token, "")
        data = text.encode("utf-8")
    elif rel == "README.md":
        text = data.decode("utf-8")
        text = text.replace(
            "# niuniu 本地调试插件",
            f"# niuniu 本地 Docker 插件副本\n\n此副本与远程服务器版分开加载、分开保存浏览器设置。默认 Docker 地址为 `{local_url}`，默认不携带任何服务令牌。"
        )
        text = text.replace("https://browser.88honpay.com", local_url).replace("http://127.0.0.1:8787", local_url)
        text = text.replace(
            "## 加载\n",
            f"## 连接本机 Docker\n\n1. 启动本机 AI Docker 服务，确认 `{local_url}/health` 可访问。\n2. 打开 WhatsApp Web 的插件“客户管理 → 远程存储与同步”。服务地址使用 `{local_url}`。\n3. 填写本机部署 `.env` 的 `CACHE_API_TOKEN`，点击保存并在 Chrome 提示时允许访问本机服务。\n4. 普通翻译、AI 和语音若单独设置 Docker 地址，也使用 `{local_url}`；此地址请使用管理台或 Docker 服务端要求的令牌。\n5. 此副本的默认远程缓存地址已改成本机回环地址，默认令牌为空；首次连接前不会携带远程服务器凭证。\n\n## 加载\n"
        )
        data = text.encode("utf-8")
    contents[rel] = data

manifest = json.loads(contents["manifest.json"])
if manifest.get("version") != version or manifest.get("manifest_version") != 3:
    raise SystemExit("扩展清单版本无效。")
manifest["name"] = "niuniu 本地 Docker"
contents["manifest.json"] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

dist = args.output_dir or workspace / "artifacts/archive/current/packages/extension"
dist.mkdir(parents=True, exist_ok=True)
folder = dist / "niuniu-extension-local-docker"
archive = dist / f"niuniu-extension-local-docker-{version}.zip"
history = workspace / ".artifacts-archive" / "package-versions" / str(time.time_ns()) / "extension-local-docker"
old = list(dist.glob("niuniu-extension-local-docker-*.zip"))
if folder.is_dir():
    history.mkdir(parents=True, exist_ok=True)
    folder.replace(history / folder.name)
for item in old:
    history.mkdir(parents=True, exist_ok=True)
    item.replace(history / item.name)
    sidecar = item.with_suffix(".zip.sha256")
    if sidecar.is_file():
        sidecar.replace(history / sidecar.name)

folder.mkdir()
for rel, data in contents.items():
    (folder / rel).write_bytes(data)
for rel, data in contents.items():
    if (folder / rel).read_bytes() != data:
        raise SystemExit(f"本地插件目录复制校验失败：{rel}")
if json.loads((folder / "manifest.json").read_text())["version"] != version:
    raise SystemExit("本地插件目录缺少有效的根 manifest.json。")
for name in ["background.js", "content.js", "sync-background.js"]:
    source = (folder / name).read_text()
    if remote_url in source or remote_token in source:
        raise SystemExit(f"本地插件文件仍含远程地址或令牌：{name}")
    if source.count(local_url) != 1:
        raise SystemExit(f"本地插件默认地址不唯一：{name}")

buffer = io.BytesIO()
with zipfile.ZipFile(buffer, "w") as bundle:
    for rel, data in sorted(contents.items()):
        info = zipfile.ZipInfo(f"niuniu-extension-local-docker/{rel}", (2020, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        bundle.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
with zipfile.ZipFile(buffer) as bundle:
    if bundle.testzip():
        raise SystemExit("本地版 ZIP 完整性验证失败。")
    for rel, data in contents.items():
        if bundle.read(f"niuniu-extension-local-docker/{rel}") != data:
            raise SystemExit(f"ZIP 与本地目录内容不一致：{rel}")
archive.write_bytes(buffer.getvalue())
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n")

readme = f'''# 浏览器扩展包 {version}

## 远程服务器版

- 直接加载目录：`niuniu-extension/`。
- ZIP：`niuniu-extension-{version}.zip`。
- 默认服务端：`{remote_url}`。

## 本地 Docker 版

- 直接加载目录：`niuniu-extension-local-docker/`。选择此文件夹即可加载，`manifest.json` 在根目录。
- ZIP：`niuniu-extension-local-docker-{version}.zip`。
- Docker 地址默认：`{local_url}`；默认令牌为空。配置连接时填写本机 `.env` 的 `CACHE_API_TOKEN`。

两份扩展目录独立加载且浏览器设置隔离；请仅加载需要使用的那一份，避免同一 WhatsApp 页面同时运行两个副本。
Chrome：打开 `chrome://extensions/`，开启开发者模式，点击“加载已解压的扩展程序”，选择对应目录。
'''
(dist / "README.md").write_text(readme)

archive_root = dist.parents[1]
checksum_dir = archive_root / "checksums"
checksum_dir.mkdir(parents=True, exist_ok=True)
checksums = []
for package in sorted(item for item in (archive_root / "packages").rglob("*") if item.suffix.lower() in {".zip", ".dmg", ".exe"}):
    checksums.append(f"{hashlib.sha256(package.read_bytes()).hexdigest()}  {package.relative_to(archive_root).as_posix()}")
(checksum_dir / "SHA256SUMS.txt").write_text("\n".join(checksums) + "\n")
print(f"可直接加载的本地 Docker 插件目录：{folder}")
print(f"ZIP：{archive}")
print(f"版本：{version}；文件数：{len(contents)}；SHA-256：{digest}")
