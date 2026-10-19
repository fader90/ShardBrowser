#!/usr/bin/env python3
"""Allowlist-only deployment archive. Never include owner keys, env or databases."""
from pathlib import Path
import hashlib
import json
import zipfile

root = Path(__file__).resolve().parent.parent
service = root / 'services/license-server'
config = json.loads((root / 'src-tauri/license-config.json').read_text())
assert (service / 'public-key.pem').read_text() == config['public_key'], 'client/server public keys differ'
files = ['package.json', 'server.mjs', 'store.mjs', 'admin-data.mjs', 'public-key.pem', 'init.mjs', 'deploy.sh', 'Dockerfile', 'compose.yml', '.dockerignore', '.env.example', 'README.md', 'DATA-MIGRATION.md', 'admin/index.html', 'admin/app.js', 'admin/style.css', 'admin/auth.css', 'admin/favicon.ico', 'scripts/data-transfer.mjs', 'tests/scale.test.mjs', 'tests/license.test.mjs', 'tests/fixture-server.mjs']
service_version = json.loads((service / 'package.json').read_text())['version']
release_version = json.loads((root / 'package.json').read_text())['version']
output_dir = root.parent / 'artifacts' / 'archive' / f'niuniu-{release_version}-final' / 'packages' / 'services' / 'license-server'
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
with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for name, data in contents.items():
        info = zipfile.ZipInfo('niuniu-license-server/' + name)
        info.external_attr = (0o100755 if name == 'deploy.sh' else 0o100644) << 16
        archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
with zipfile.ZipFile(output) as archive:
    assert archive.testzip() is None
    for name, data in contents.items():
        assert archive.read('niuniu-license-server/' + name) == data
digest = hashlib.sha256(output.read_bytes()).hexdigest()
output.with_suffix('.zip.sha256').write_text(f'{digest}  {output.name}\n')
print(f'{output} ({output.stat().st_size} bytes, contents verified)')
