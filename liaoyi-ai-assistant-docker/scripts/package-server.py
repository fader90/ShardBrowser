#!/usr/bin/env python3
"""打包服务器部署文件；正式归档仅保留该服务最新 ZIP。"""
import hashlib
import json
import argparse
import re
import zipfile
import io
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

root = Path(__file__).resolve().parent.parent
version = json.loads((root / 'package.json').read_text())['version']
service_version = re.search(r'const SERVICE_VERSION = "([^"]+)"', (root / 'server.js').read_text()).group(1)
extension_manifest_path = root.parent / 'shardx-web-assistant-local' / 'manifest.json'
extension_version = json.loads(extension_manifest_path.read_text())['version'] if extension_manifest_path.is_file() else 'unknown'
if version != service_version:
    raise SystemExit('package.json 与 server.js 版本不一致，停止打包。')
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output-dir', type=Path, help='覆盖默认正式归档中的服务分类目录')
args = parser.parse_args()
files = [
    '.dockerignore', '.env.example', 'DEPLOYMENT.md', 'Dockerfile', 'HOT_CONFIG.md', 'HOT_CONFIG_AUDIT.md', 'CONFIG_TRANSLATION_FIX.md', 'README.md', 'CUSTOMER_DATA_AUDIT.md', 'REALTIME_BACKUP_AUDIT.md',
    'admin-store.js', 'read-worker.js', 'proxy.js', 'security.js', 'admin/admin.css', 'admin/admin.js', 'admin/index.html', 'admin/favicon.svg',
    'config/runtime.example.json', 'config/runtime.example.zh-CN.md', 'config/runtime.json',
    'docker-compose.yml', 'package.json', 'package-lock.json', 'runtime-config.js', 'runtime-defaults.json', 'scripts/data-transfer.mjs', 'DATA-MIGRATION.md', 'scripts/check-config.mjs', 'scripts/prepare-config.mjs', 'scripts/docker-entrypoint.sh', 'server.js', 'store.js', 'translation.js',
]
for rel in ['config/runtime.json', 'config/runtime.example.json']:
    config = json.loads((root / rel).read_text())
    if any(value for value in config.get('secrets', {}).values()):
        raise SystemExit(f'{rel} 含非空 secrets，停止打包以避免包含实际密钥。')
contents = {}
for rel in files:
    src = root / rel
    if src.is_symlink() or not src.is_file():
        raise SystemExit(f'打包文件无效：{rel}')
    contents[rel] = src.read_bytes()
instructions = f'''# niuniu 服务器部署包 · {version}

解压后目录为 `liaoyi-ai-assistant-docker`。本包为源码构建包，服务器需能拉取 Node 基础镜像和 npm 依赖。

## 已有服务升级

1. 解压至临时目录，将服务端代码、admin/、runtime-defaults.json、scripts/check-config.mjs、Dockerfile、package.json、package-lock.json 等更新文件复制到原部署目录。
2. 保留原 `.env`、`config/runtime.json`、WORKSPACE_ID、Compose 项目名和数据卷。不要用默认配置覆盖生产密钥或自定义设置。
   本版默认值已与 runtime-defaults.json 对齐；已有部署的 runtime.json 不会被覆盖，需按实际需要合并新默认字段。普通翻译主服务为智谱，fallbackOrder 为 Groq、Google、Gemini。
3. 在原部署目录执行 `docker compose up -d --build`，然后执行 `docker compose ps`。
4. `curl http://127.0.0.1:8787/health` 应返回版本 `{version}`。浏览器刷新 `/admin/` 后输入管理令牌。

不要执行 `docker compose down -v`。如果原服务使用 `docker compose -p 名称`，升级继续使用相同名称。

## 首次部署

复制 `.env.example` 为 `.env` 并填写至少 24 位 CACHE_API_TOKEN，按需填写上游 Key。已有部署不要重复复制覆盖 .env。
执行 `docker compose up -d --build`。默认绑定宿主机 127.0.0.1:8787，可由原 HTTPS 反向代理转发。
管理台使用 BACKUP_ADMIN_TOKEN；未设置独立令牌时使用 CACHE_API_TOKEN。

## 新版管理台

客户资料、聊天记录、数据导出为三个独立视图。左侧选择账号；客户详情内直接打开聊天或导出。
仅有客户资料时也能导出资料 TXT/JSON。聊天导出显示账号、客户与筛选范围。
“刷新数据”保留当前选择和已应用筛选；同一浏览器会话内刷新会恢复管理令牌，退出管理台后清除。

8787系统配置编辑、自动备份检查与 SOCKS5 上游代理需要配合 Docker{version}；聊天自动采集配合插件{extension_version}。
客户资料及已选/未选标签一并同步，8787客户详情可查看；升级保留原配置与数据卷。

本版本修复 SOCKS5 代理开关在默认显式配置模式下被隐藏的问题；开关现位于系统配置页共用的服务端密钥与上游地址区域最前，可明确覆盖或恢复启动环境中的代理设置。文件未加载时不要用默认值覆盖原文件；可执行 `docker compose exec liaoyi-cache node scripts/check-config.mjs` 查看脱敏文件权限/格式诊断。

MANIFEST.json 包含逐文件 SHA-256；ZIP 旁的 .sha256 校验文件在所在分类目录执行 `shasum -a 256 -c 文件名.zip.sha256`。
客户字段完整性见 CUSTOMER_DATA_AUDIT.md；自动备份范围与限制见 REALTIME_BACKUP_AUDIT.md；配置说明见 DEPLOYMENT.md、HOT_CONFIG.md 和 config/runtime.example.zh-CN.md。
'''
contents['部署说明.md'] = instructions.encode()
manifest = {'service': 'liaoyi-ai-assistant-docker', 'brand': 'niuniu', 'version': version,
            'created_at': datetime.now(timezone(timedelta(hours=8))).isoformat(timespec='seconds'),
            'files': [{'path': rel, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
                      for rel, data in sorted(contents.items())]}
contents['MANIFEST.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
dist = args.output_dir or root.parent / 'artifacts/archive' / 'current/packages/services/ai-docker'
dist.mkdir(parents=True, exist_ok=True)
archive = dist / f'liaoyi-ai-assistant-docker-server-{version}.zip'
buffer = io.BytesIO()
with zipfile.ZipFile(buffer, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
    for rel, data in sorted(contents.items()):
        bundle.writestr('liaoyi-ai-assistant-docker/' + rel, data)
with zipfile.ZipFile(buffer) as bundle:
    if bundle.testzip():
        raise SystemExit('ZIP 完整性验证失败。')
    for rel, data in contents.items():
        if bundle.read('liaoyi-ai-assistant-docker/' + rel) != data:
            raise SystemExit(f'打包内容不一致：{rel}')
history = root.parent / '.artifacts-archive' / 'package-versions' / str(time.time_ns()) / 'ai-docker'
previous = list(dist.glob('liaoyi-ai-assistant-docker-server-*.zip')) + list(dist.glob('部署说明-*.md'))
previous_readme = dist / 'README.md'
if previous_readme.is_file():
    history.mkdir(parents=True, exist_ok=True)
    previous_readme.replace(history / previous_readme.name)
for item in previous:
    history.mkdir(parents=True, exist_ok=True)
    item.replace(history / item.name)
    if item.suffix == '.zip':
        sidecar = item.with_suffix('.zip.sha256')
        if sidecar.is_file():
            sidecar.replace(history / sidecar.name)
archive.write_bytes(buffer.getvalue())
sha = hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix('.zip.sha256').write_text(f'{sha}  {archive.name}\n')
(dist / f'部署说明-{version}.md').write_text(instructions)
package_readme = f'''# AI/客户资料服务包 {version}

文件：`{archive.name}`。

升级请按 `部署说明-{version}.md` 操作。保留现有 `.env`、`config/runtime.json`、`WORKSPACE_ID` 和数据卷；服务代码更新后在原部署目录运行 `docker compose up -d --build`。不要执行 `docker compose down -v`。

当前服务仅保留最新版本 ZIP。旧版本包移入工作区外层 `.artifacts-archive/package-versions/`。

```sh
shasum -a 256 -c {archive.name}.sha256
```
'''
(dist / 'README.md').write_text(package_readme)
archive_root = dist.parents[2]
checksum_dir = archive_root / 'checksums'
checksum_dir.mkdir(parents=True, exist_ok=True)
checksums = []
for package in sorted(path for path in (archive_root / 'packages').rglob('*') if path.suffix.lower() in {'.zip', '.dmg', '.exe'}):
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    checksums.append(f'{digest}  {package.relative_to(archive_root).as_posix()}')
(checksum_dir / 'SHA256SUMS.txt').write_text('\n'.join(checksums) + '\n')
print(f'已生成并逐文件校验：{archive}')
print(f'文件数：{len(contents)}；大小：{archive.stat().st_size} bytes')
print(f'SHA-256：{sha}')
