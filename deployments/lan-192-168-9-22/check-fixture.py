#!/usr/bin/env python3
"""Check real distribution settings and ZIP payloads in original/modified copies."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys

RECIPE = Path(__file__).resolve().parent
ROOT = RECIPE.parents[1]
EVIDENCE = ROOT / 'artifacts/branches/192.168.9.22/archive/verification'
phase, directory = sys.argv[1:]
directory = Path(directory)
node = '/Users/macbock/.nvm/versions/node/v22.21.1/bin/node'
script = "const fs=require('fs'),vm=require('vm');const c=vm.createContext({});vm.runInContext(fs.readFileSync(process.argv[1],'utf8'),c);process.stdout.write(JSON.stringify(c.NIUNIU_DEPLOYMENT));"
settings = json.loads(subprocess.check_output([node, '-e', script, str(directory/'deployment-settings.js')]))
version = json.loads((directory/'manifest.json').read_text())['version']
if phase in {'BASELINE','ROLLBACK'} and version == '1.7.93.1':
    previous = json.loads((EVIDENCE/'previous-lan-hashes.json').read_text())
    prefix = 'extension/niuniu-extension/'
    hashes = {name[len(prefix):]:value for name,value in previous.items() if name.startswith(prefix)}
    assert {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in directory.iterdir() if p.is_file()} == hashes
    assert all(settings[key]=='http://192.168.9.22:8999' for key in ['translationUrl','aiUrl','syncUrl'])
    print(f'{phase} PASS version=1.7.93.1 files={len(hashes)} hashes=PASS host_port=8999')
    raise SystemExit(0)
expected = '1.7.93.2' if phase == 'MODIFIED' else '1.7.93'
assert version == expected
if phase == 'MODIFIED':
    sys.path.insert(0, str(RECIPE))
    from prepare import token
    assert settings == {'translationMode':'docker','translationUrl':'http://192.168.9.22:18999',
        'aiUrl':'http://192.168.9.22:18999','syncUrl':'http://192.168.9.22:18999','token':token()}
    hosts = json.loads((directory/'manifest.json').read_text())['host_permissions']
    assert 'http://192.168.9.22/*' in hosts
    for name in ['content.js','background.js','sync-background.js','deployment-settings.js','manifest.json']:
        source = (directory/name).read_text()
        assert '10.0.0.22' not in source and 'browser.88honpay.com' not in source
        if name.endswith('.js'):
            subprocess.run([node,'--check',str(directory/name)],check=True)
    print('MODIFIED PASS version=1.7.93.2 routes=3 host_permission=PASS token=PASS syntax=PASS')
else:
    hashes = json.loads((EVIDENCE/'original-extension-hashes.json').read_text())
    assert {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in directory.iterdir() if p.is_file()} == hashes
    assert settings['translationUrl'] == 'http://10.0.0.22:8999'
    assert settings['syncUrl'] == 'https://browser.88honpay.com'
    print(f'{phase} PASS version=1.7.93 files={len(hashes)} hashes=PASS original_routes=PASS')
