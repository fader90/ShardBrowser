#!/usr/bin/env python3
"""打包服务器部署文件；正式归档仅保留该服务最新 ZIP。"""
import hashlib
import json
import argparse
import re
import stat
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
parser.add_argument('--extension-version', help='本次配套发布的插件版本；缺省读取工作区插件 manifest')
args = parser.parse_args()
if args.extension_version:
    if not re.fullmatch(r'\d+\.\d+\.\d+(?:\.\d+)?', args.extension_version):
        parser.error('--extension-version 必须为有效插件版本号')
    extension_version = args.extension_version
files = [
    '.dockerignore', '.env.example', 'DEPLOYMENT.md', 'Dockerfile', 'HOT_CONFIG.md', 'HOT_CONFIG_AUDIT.md', 'CONFIG_TRANSLATION_FIX.md', 'README.md', 'CUSTOMER_DATA_AUDIT.md', 'REALTIME_BACKUP_AUDIT.md', 'UNIFIED_DEPLOYMENT_AUDIT.md',
    'admin-store.js', 'read-worker.js', 'proxy.js', 'security.js', 'admin/admin.css', 'admin/admin.js', 'admin/index.html', 'admin/favicon.svg',
    'config/runtime.example.json', 'config/runtime.example.zh-CN.md', 'config/runtime.json',
    'docker-compose.yml', 'package.json', 'package-lock.json', 'runtime-config.js', 'runtime-defaults.json', 'scripts/data-transfer.mjs', 'scripts/snapshot-chunks.mjs', 'scripts/snapshot-lock.mjs', 'snapshot-retention.js', 'scripts/migrate-data-volume.sh', 'DATA-MIGRATION.md', 'scripts/check-config.mjs', 'scripts/prepare-config.mjs', 'scripts/docker-entrypoint.sh', 'server.js', 'store.js', 'snapshots.js', 'translation.js', 'connections.js',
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
instructions = f'''# niuniu 统一服务部署包 · {version}

本地与远程使用同一个ZIP，容器内部固定8787；宿主机地址、端口、容器名及DATA_DIR在.env中设置。数据默认写入宿主机/app/ws-ai-docker/data，容器路径为/data/cache.db。详细中文填写示例见.env.example及DEPLOYMENT.md。

- 首次本地：PUBLISH_ADDRESS=0.0.0.0，PUBLISH_PORT=8999，CONTAINER_NAME=niuniu-local-ai-docker-8999；项目名默认跟随自定义容器名，DATA_DIR设置为该服务独立目录，插件访问主机实际IP（默认http://10.0.0.10:8999）。
- 首次远程：PUBLISH_ADDRESS=127.0.0.1，PUBLISH_PORT=8787，DATA_DIR=/app/ws-ai-docker/data；HTTPS反向代理转发到该端口，插件使用对外域名。
- 三项共用一个实际服务：DOCKER_SERVICE_URL填写对外地址，DOCKER_SERVICE_TOKEN空时使用本服务CACHE_API_TOKEN。
- 本地翻译+远程同步：填写TRANSLATION_DOCKER_URL/TOKEN、AI_DOCKER_URL/TOKEN、SYNC_DOCKER_URL/TOKEN，令牌分别属于各项目标服务。
- 每台服务各自使用独立.env、runtime.json和宿主机DATA_DIR。单项地址/令牌与后台secrets优先级见.env注释。
- Docker模式下服务商、语言方向、提示词/上下文、模型、缓存和备份策略读取服务端热配置；客户显示默认值由服务端提供，个人客户显示开关仍保存在本机；插件还保留连接、输入框实时翻译和悬浮时间本地偏好。

已有部署升级保留原.env、config/runtime.json、项目名、容器名、WORKSPACE_ID和数据目录。旧版数据仍在Docker命名卷时，按DEPLOYMENT.md先运行scripts/migrate-data-volume.sh；脚本校验SQLite后复制到/app/ws-ai-docker/data，并保留旧卷。勿改用新的空目录，也不要执行docker compose down -v。

首次部署复制.env.example为.env并填写至少24字符CACHE_API_TOKEN；已有部署不要复制覆盖原.env。旧版命名卷须先运行`sh scripts/migrate-data-volume.sh <旧容器名> /app/ws-ai-docker/data`，确认迁移成功并且原卷仍在，再在原目录执行`docker compose build --pull=false`和`docker compose up -d --force-recreate`。脚本执行顺序及验证方法见DEPLOYMENT.md。

压缩去重数据库快照默认开启：启动、首次聊天上传后及每60分钟；宿主机SNAPSHOT_DATA_DIR默认/app/ws-ai-docker/snapshots，与主库分开。数据无变化时复用已有恢复点；默认每6小时清理，近24小时保留全部、近30天每日一份、更早每月一份，并额外保留包含唯一业务记录的快照。删除前完整校验及逐行覆盖核对，翻译缓存不作为永久历史保留；仅回收无人引用且满24小时的共享块。新快照256KiB块gzip压缩去重，共享数据保存在同级objects。下载须带objects，或先portable导出独立全量包。后台系统配置可查看状态/立即创建。日志不替代聊天数据库，请监控空间并另存异机。校验/恢复到独立副本的方法见DATA-MIGRATION.md。

不要执行docker compose down -v。升级后/health应返回{version}，刷新/admin/，令牌为BACKUP_ADMIN_TOKEN（未独立设置时用CACHE_API_TOKEN）。插件更新到{extension_version}。

MANIFEST.json记录逐文件SHA256。包旁.sha256可在同目录执行shasum -a 256 -c 文件名.zip.sha256。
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
        entry = zipfile.ZipInfo('liaoyi-ai-assistant-docker/' + rel)
        entry.create_system = 3
        mode = 0o755 if rel in {'scripts/docker-entrypoint.sh', 'scripts/migrate-data-volume.sh'} else 0o644
        entry.external_attr = (stat.S_IFREG | mode) << 16
        bundle.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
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

升级请按 `部署说明-{version}.md` 操作。保留现有 `.env`、`config/runtime.json`、`WORKSPACE_ID` 和 `DATA_DIR`；旧版命名卷先用包内脚本迁移并验证，再在原目录运行 `docker compose build --pull=false` 和 `docker compose up -d --force-recreate`。不要执行 `docker compose down -v`。

当前服务仅保留最新版本 ZIP。旧版本包移入工作区外层 `.artifacts-archive/package-versions/`。

本地和远程使用同一套服务包。本地使用8999端口时，在现有 `.env` 中设置 `PUBLISH_PORT=8999`，保留原 `DATA_DIR`、项目名和令牌。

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
