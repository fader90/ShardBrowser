#!/usr/bin/env python3
"""Create isolated LAN extension and service distributions without changing formal files."""
from pathlib import Path
import difflib
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[2]
RECIPE = Path(__file__).resolve().parent
ARCHIVE = ROOT / 'artifacts/branches/192.168.9.22/archive'
EVIDENCE = ARCHIVE / 'verification'
URL = 'http://192.168.9.22:18999'
VERSION = '1.7.93.2'


def token():
    value = os.environ.get('NIUNIU_VARIANT_TOKEN', '')
    if not value:
        values = dict(line.split('=', 1) for line in (RECIPE / '.env').read_text().splitlines()
                      if '=' in line and not line.startswith('#'))
        value = values.get('NIUNIU_VARIANT_TOKEN', '').strip()
    if len(value) < 24 or any(c in value for c in '\r\n\x00'):
        raise ValueError('NIUNIU_VARIANT_TOKEN must be a single-line token of at least 24 characters')
    return value


def digest(data):
    return hashlib.sha256(data).hexdigest()


def bundle(directory, output):
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for p in sorted(directory.rglob('*')):
            if p.is_file():
                z.write(p, str(Path(directory.name) / p.relative_to(directory)))
    with zipfile.ZipFile(output) as z:
        assert z.testzip() is None
    output.with_suffix('.zip.sha256').write_text(f'{digest(output.read_bytes())}  {output.name}\n')


def main():
    secret = token()
    target = ARCHIVE / 'packages/extension'
    if target.exists():
        raise FileExistsError(f'Release already exists: {target}')
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    source = ROOT / 'artifacts/archive/current/packages/extension/niuniu-extension'
    assert json.loads((source / 'manifest.json').read_text())['version'] == '1.7.93'
    baseline = EVIDENCE / 'baseline-extension'
    shutil.copytree(source, baseline)
    extension = target / 'niuniu-extension'
    shutil.copytree(source, extension)
    original_hashes = {p.name: digest(p.read_bytes()) for p in source.iterdir() if p.is_file()}
    (EVIDENCE / 'original-extension-hashes.json').write_text(json.dumps(original_hashes, indent=2)+'\n')
    for name in ['background.js', 'content.js', 'sync-background.js']:
        p = extension / name
        s = p.read_text().replace('"1.7.93"', json.dumps(VERSION))
        s = s.replace('http://10.0.0.22:8999', URL).replace('https://browser.88honpay.com', URL)
        s = s.replace('944dac6d-e9b5-40c0-bb21-2b3bb9975b28', secret)
        p.write_text(s)
    settings = {'translationMode': 'docker', 'translationUrl': URL,
                'aiUrl': URL, 'syncUrl': URL, 'token': secret}
    (extension / 'deployment-settings.js').write_text(
        '// Independent LAN distribution; persisted user connections remain unchanged.\n'
        'globalThis.NIUNIU_DEPLOYMENT = Object.freeze('+json.dumps(settings, indent=2)+');\n')
    manifest = json.loads((extension / 'manifest.json').read_text())
    manifest['version'] = VERSION
    manifest['name'] = 'niuniu · 192.168.9.22'
    manifest['host_permissions'] = list(dict.fromkeys(
        'http://192.168.9.22/*' if v in ['http://10.0.0.22/*', 'https://browser.88honpay.com/*'] else v
        for v in manifest['host_permissions']))
    (extension / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n')
    extension_readme = (f'# niuniu {VERSION} · 192.168.9.22 独立分支\n\n'
        f'普通翻译、AI、客户资料、聊天同步统一连接 `{URL}`。访问令牌已预置。\n'
        '基于正式 1.7.93，仅修改分支版本、默认连接和地址权限，保留原功能。\n'
        '已有浏览器的自定义连接不会被自动覆盖；可在连接设置中切换新地址和令牌。\n')
    (extension / 'README.md').write_text(extension_readme)
    (target / 'README.md').write_text(extension_readme + '\n加载 `niuniu-extension/` 或解压同目录 ZIP 后加载。\n')
    bundle(extension, target / f'niuniu-extension-{VERSION}-lan-192.168.9.22.zip')
    diffs = []
    for p in sorted(extension.iterdir()):
        if p.is_file() and p.read_bytes() != (baseline / p.name).read_bytes():
            diffs.extend(difflib.unified_diff((baseline / p.name).read_text().splitlines(True),
                         p.read_text().splitlines(True), fromfile='baseline/'+p.name, tofile='modified/'+p.name))
    (EVIDENCE / 'DIFF_FILE.patch').write_text(''.join(diffs))
    shutil.copy2(target / f'niuniu-extension-{VERSION}-lan-192.168.9.22.zip', EVIDENCE / 'MODIFIED_FILE.zip')
    service_out = ARCHIVE / 'packages/services/ai-docker'
    subprocess.run(['python3', str(ROOT/'liaoyi-ai-assistant-docker/scripts/package-server.py'),
                    '--output-dir', str(service_out), '--extension-version', VERSION], check=True)
    generic = service_out / 'liaoyi-ai-assistant-docker-server-1.6.49.zip'
    service = service_out / 'liaoyi-ai-assistant-docker'
    with zipfile.ZipFile(generic) as z:
        assert z.testzip() is None
        z.extractall(service_out)
    env = (service / '.env.example').read_text()
    replacements = {'CACHE_API_TOKEN': secret, 'PUBLISH_ADDRESS': '0.0.0.0', 'PUBLISH_PORT': '18999',
        'CONTAINER_NAME': 'niuniu-lan-192-168-9-22-18999', 'COMPOSE_PROJECT_NAME': 'niuniu-lan-192-168-9-22-18999',
        'DOCKER_SERVICE_URL': URL, 'DOCKER_SERVICE_TOKEN': '',
        'WORKSPACE_ID': 'lan-192-168-9-22-18999',
        'DATA_DIR': '/app/niuniu-lan-192-168-9-22-18999/data',
        'SNAPSHOT_DATA_DIR': '/app/niuniu-lan-192-168-9-22-18999/snapshots'}
    for key, value in replacements.items():
        env, count = re.subn(r'^'+key+r'=.*$', key+'='+value, env, flags=re.M)
        assert count == 1, key
    (service / '.env').write_text(env)
    (service / '.env').chmod(0o600)
    (service / '.env.example').write_text(re.sub(r'^CACHE_API_TOKEN=.*$', 'CACHE_API_TOKEN=', env, flags=re.M))
    # Package only clean template runtime, never development runtime overrides or credentials.
    runtime = json.loads((service / 'config/runtime.example.json').read_text())
    assert not any(runtime.get('secrets', {}).values())
    (service / 'config/runtime.json').write_text(json.dumps(runtime, ensure_ascii=False, indent=2)+'\n')
    instructions = (f'# 192.168.9.22 独立服务部署包 · 1.6.49\n\n'
        f'插件与双端桌面默认统一访问 `{URL}`，管理台 `{URL}/admin/`。\n'
        '包内 `.env` 已设置本次访问令牌、宿主机端口18999、容器内部端口8787。\n'
        '容器名和Compose项目名均为niuniu-lan-192-168-9-22-18999，服务键也已独立命名。\n'
        '首次部署无需覆盖 `.env`；在目标服务器新建/app/niuniu-lan-192-168-9-22-18999，\n'
        '将ZIP解压到此独立目录，不要上传或解压到原项目目录。然后执行：\n\n'
        '```sh\ncd /app/niuniu-lan-192-168-9-22-18999/liaoyi-ai-assistant-docker\n'
        'docker compose -p niuniu-lan-192-168-9-22-18999 build --pull=false niuniu-lan-18999\n'
        'docker compose -p niuniu-lan-192-168-9-22-18999 up -d --force-recreate --no-deps niuniu-lan-18999\n'
        'curl -f http://127.0.0.1:18999/health\n```\n\n'
        '以上命令固定独立项目和服务，只重建本新服务，不操作其他Compose项目。端口或外部同名容器冲突由Docker报错。\n'
        '可选只读诊断：python3 deploy-isolated.py --check-only；它不是直接Compose启动的必要步骤。\n'
        '在 `.env` 或管理台配置需要的上游模型 Key。此包不含旧客户、聊天、数据库或旧服务 Key。\n'
        '客户/聊天数据写入/app/niuniu-lan-192-168-9-22-18999/data，快照写入同目录snapshots。\n'
        '已有部署升级请保留原 .env、config/runtime.json、WORKSPACE_ID 和数据路径；不要清空已有数据库。\n'
        '本包仅新建独立服务，不会自动迁移旧服务数据。\n')
    (service / '部署说明.md').write_text(instructions)
    shutil.copy2(RECIPE / 'deploy-isolated.py', service / 'deploy-isolated.py')
    # Independent Compose project, service key, container name, and host port.
    compose = (service / 'docker-compose.yml').read_text().replace('  liaoyi-cache:', '  niuniu-lan-18999:')
    compose = compose.replace('liaoyi-ai-assistant-docker}}', 'niuniu-lan-192-168-9-22-18999}}')
    compose = compose.replace('${CONTAINER_NAME:-liaoyi-shared-cache}', '${CONTAINER_NAME:-niuniu-lan-192-168-9-22-18999}')
    compose = compose.replace('${PUBLISH_ADDRESS:-127.0.0.1}:${PUBLISH_PORT:-8787}:8787', '${PUBLISH_ADDRESS:-0.0.0.0}:${PUBLISH_PORT:-18999}:8787')
    compose = compose.replace('${WORKSPACE_ID:-default}', '${WORKSPACE_ID:-lan-192-168-9-22-18999}')
    compose = compose.replace('${DATA_DIR:-../data}', '${DATA_DIR:-/app/niuniu-lan-192-168-9-22-18999/data}')
    compose = compose.replace('${SNAPSHOT_DATA_DIR:-../snapshots}', '${SNAPSHOT_DATA_DIR:-/app/niuniu-lan-192-168-9-22-18999/snapshots}')
    (service / 'docker-compose.yml').write_text(compose)
    (service_out / 'README.md').write_text(instructions)
    (service_out / '部署说明-1.6.49.md').write_text(instructions)
    (service / 'MANIFEST.json').unlink()
    entries = [{'path': str(p.relative_to(service)), 'bytes': p.stat().st_size,
                'sha256': digest(p.read_bytes())} for p in sorted(service.rglob('*')) if p.is_file()]
    (service / 'MANIFEST.json').write_text(json.dumps({'version': '1.6.49',
        'variant': 'lan-192.168.9.22', 'files': entries}, ensure_ascii=False, indent=2)+'\n')
    for p in (service / 'scripts').glob('*.sh'):
        p.chmod(p.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    bundle(service, service_out / 'liaoyi-ai-assistant-docker-server-1.6.49-lan-192.168.9.22.zip')
    # Generic package was only an intermediate in this new directory, not a formal artifact.
    generic.unlink()
    generic.with_suffix('.zip.sha256').unlink()
    print(f'PREPARE PASS extension={VERSION} service=1.6.49 routes={URL} token=preset')


if __name__ == '__main__':
    main()
