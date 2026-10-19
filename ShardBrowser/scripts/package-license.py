#!/usr/bin/env python3
"""Allowlist-only deployment archive. Never include owner keys, env or databases."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import zipfile
import io
import time

root = Path(__file__).resolve().parent.parent
service = root / 'services/license-server'
config = json.loads((root / 'src-tauri/license-config.json').read_text())
assert (service / 'public-key.pem').read_text() == config['public_key'], 'client/server public keys differ'
files = ['package.json', 'server.mjs', 'store.mjs', 'admin-data.mjs', 'public-key.pem', 'init.mjs', 'deploy.sh', 'Dockerfile', 'compose.yml', '.dockerignore', '.env.example', 'README.md', 'DATA-MIGRATION.md', 'admin/index.html', 'admin/app.js', 'admin/style.css', 'admin/network.css', 'admin/auth.css', 'admin/favicon.ico', 'scripts/data-transfer.mjs', 'scripts/debug-local.mjs', 'tests/scale.test.mjs', 'tests/license.test.mjs', 'tests/fixture-server.mjs', 'tests/admin-ui.browser.mjs']
service_version = json.loads((service / 'package.json').read_text())['version']
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output-dir', type=Path, help='Existing delivery classification to receive this service update')
args = parser.parse_args()
output_dir = args.output_dir or root.parent / 'artifacts' / 'archive' / 'current' / 'packages' / 'services' / 'license-server'
output_dir.mkdir(parents=True, exist_ok=True)
output = output_dir / f'niuniu-license-server-{service_version}.zip'
contents = {}
for name in files:
    path = service / name
    assert path.is_file() and not path.is_symlink(), name
    data = path.read_bytes()
    assert b'PRIVATE KEY-----' not in data, f'private key found in {name}'
    contents[name] = data
contents['MANIFEST.json'] = (json.dumps({name: hashlib.sha256(data).hexdigest() for name, data in contents.items()}, indent=2) + '\n').encode()
buffer = io.BytesIO()
with zipfile.ZipFile(buffer, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for name, data in contents.items():
        info = zipfile.ZipInfo('niuniu-license-server/' + name)
        info.external_attr = (0o100755 if name == 'deploy.sh' else 0o100644) << 16
        archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
with zipfile.ZipFile(buffer) as archive:
    assert archive.testzip() is None
    for name, data in contents.items():
        assert archive.read('niuniu-license-server/' + name) == data
history = root.parent / '.artifacts-archive' / 'package-versions' / str(time.time_ns()) / 'license-server'
previous = list(output_dir.glob('niuniu-license-server-*.zip'))
for item in previous:
    history.mkdir(parents=True, exist_ok=True)
    item.replace(history / item.name)
    sidecar = item.with_suffix('.zip.sha256')
    if sidecar.is_file():
        sidecar.replace(history / sidecar.name)
output.write_bytes(buffer.getvalue())
digest = hashlib.sha256(output.read_bytes()).hexdigest()
output.with_suffix('.zip.sha256').write_text(f'{digest}  {output.name}\n')
archive_root = output_dir.parents[2]
checksum_dir = archive_root / 'checksums'
checksum_dir.mkdir(parents=True, exist_ok=True)
checksums = []
for package in sorted(path for path in (archive_root / 'packages').rglob('*') if path.suffix.lower() in {'.zip', '.dmg', '.exe'}):
    package_digest = hashlib.sha256(package.read_bytes()).hexdigest()
    checksums.append(f'{package_digest}  {package.relative_to(archive_root).as_posix()}')
(checksum_dir / 'SHA256SUMS.txt').write_text('\n'.join(checksums) + '\n')
print(f'{output} ({output.stat().st_size} bytes, contents verified)')
