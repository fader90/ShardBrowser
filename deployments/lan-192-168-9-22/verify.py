#!/usr/bin/env python3
"""Verify new LAN artifacts, native binaries, signed DMG, server auth/routes, preservation."""
from pathlib import Path
import hashlib
import json
import os
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from prepare import ARCHIVE, EVIDENCE, ROOT, URL, token

NODE = '/Users/macbock/.nvm/versions/node/v22.21.1/bin/node'
LOG = []


def digest(data):
    return hashlib.sha256(data).hexdigest()


def run(args, cwd=ROOT, env=None):
    p = subprocess.run([str(x) for x in args], cwd=cwd, env=env, capture_output=True, text=True)
    LOG.append('$ '+ ' '.join(str(x) for x in args)+'\n'+p.stdout+p.stderr+f'EXIT={p.returncode}\n')
    if p.returncode:
        raise RuntimeError(LOG[-1])
    return p.stdout


def check_embedded(binary, provenance, extension):
    data = binary.read_bytes()
    assert digest(data) == provenance['binary']['sha256']
    for name, sha in provenance['extension_files'].items():
        raw = (extension/name).read_bytes()
        assert digest(raw) == sha and raw in data, name


def http_test():
    service = EVIDENCE/'service-regression'
    assert service.is_dir(), 'Run the service regression harness setup first'
    deployed = ARCHIVE/'packages/services/ai-docker/liaoyi-ai-assistant-docker'
    env = os.environ.copy()
    for line in (deployed/'.env').read_text().splitlines():
        if '=' in line and not line.startswith('#'):
            k, v = line.split('=',1)
            env[k] = v
    with tempfile.TemporaryDirectory(prefix='niuniu-lan-http-') as temp:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port = sock.getsockname()[1]
        env.update(PORT=str(port), DB_PATH=temp+'/cache.db', RUNTIME_CONFIG_PATH=str(deployed/'config/runtime.json'),
            RUNTIME_MODEL_CONFIG_PATH=str(deployed/'.env'), BACKUP_SNAPSHOT_ENABLED='false',
            NODE_OPTIONS='--preserve-symlinks --preserve-symlinks-main')
        with (EVIDENCE/'logs/service-http.log').open('w') as log:
            child = subprocess.Popen([NODE,'server.js'],cwd=service,env=env,stdout=log,stderr=subprocess.STDOUT)
            try:
                local = f'http://127.0.0.1:{port}'
                for _ in range(100):
                    try:
                        with urllib.request.urlopen(local+'/health',timeout=1) as response:
                            health = json.load(response)
                        break
                    except (OSError, urllib.error.URLError):
                        if child.poll() is not None:
                            raise RuntimeError('Packaged server exited before health check')
                        time.sleep(.05)
                else:
                    raise TimeoutError('Packaged server health timeout')
                assert '1.6.49' in json.dumps(health)
                def post(route, body, bearer=token()):
                    headers = {'Content-Type':'application/json'}
                    if bearer:
                        headers['Authorization'] = 'Bearer '+bearer
                    request = urllib.request.Request(local+route,json.dumps(body).encode(),headers)
                    with urllib.request.urlopen(request,timeout=5) as res:
                        return json.load(res)
                routes = post('/v1/connections/settings',{})['routes']
                assert set(routes) == {'translation','ai','sync'}
                for route in routes.values():
                    assert route['url'] == URL and route['token'] == token()
                try:
                    post('/v1/connections/settings',{},bearer='')
                except urllib.error.HTTPError as error:
                    assert error.code == 401
                else:
                    raise AssertionError('Anonymous request was accepted')
                account, jid = '10001@c.us','20001@c.us'
                profile = {'name':'LAN fixture','note':'新分支保存验证','stage':'已成交','intent':'高意向','tagIds':[]}
                post('/v1/sync/push',{'accountId':account,'changes':[
                    {'key':'contact:'+jid,'baseRevision':0,'value':profile}]})
                records = post('/v1/sync/pull',{'accountId':account,'since':0})['records']
                assert any(x['key']=='contact:'+jid and x['value']['note']==profile['note'] for x in records)
                print('HTTP PASS packaged_server=1.6.49 health=200 authorized=200 anonymous=401 routes=3 profile_save_reload=PASS')
                LOG.append('HTTP fixture: packaged runtime, configured token, temporary SQLite, health 200, auth 200, anonymous 401, three routes match, profile save/pull PASS\n')
            finally:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


def main():
    try:
        ext = ARCHIVE/'packages/extension/niuniu-extension'
        for p in (ARCHIVE/'packages').rglob('*.zip'):
            with zipfile.ZipFile(p) as z:
                assert z.testzip() is None, p
                if p.parent.name == 'extension':
                    for name in z.namelist():
                        assert z.read(name) == (p.parent/name).read_bytes()
        service = ARCHIVE/'packages/services/ai-docker/liaoyi-ai-assistant-docker'
        manifest = json.loads((service/'MANIFEST.json').read_text())
        for entry in manifest['files']:
            assert digest((service/entry['path']).read_bytes()) == entry['sha256']
        assert not any(json.loads((service/'config/runtime.json').read_text()).get('secrets',{}).values())
        assert not list(service.rglob('*.db')) and not list(service.rglob('*.sqlite'))
        # Compose rendering validates environment interpolation without printing the token.
        run(['docker','compose','--env-file','.env','config','--quiet'],cwd=service)
        # Parse without writing the rendered configuration, which contains credentials.
        import importlib.util
        spec = importlib.util.spec_from_file_location('isolated',service/'deploy-isolated.py')
        isolated = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(isolated)
        rendered = json.loads(subprocess.check_output(['docker','compose','--env-file','.env',
            'config','--format','json'],cwd=service,text=True))
        isolated.validate_compose(rendered)
        assert rendered['services'][isolated.SERVICE]['environment']['WORKSPACE_ID'] == 'lan-192-168-9-22-18999'
        windows = ARCHIVE/'packages/desktop/windows'
        macos = ARCHIVE/'packages/desktop/macos'
        wp = json.loads((windows/'BUILD-PROVENANCE.json').read_text())
        mp = json.loads((macos/'BUILD-PROVENANCE-2.1.37.json').read_text())
        assert wp['app_version'] == mp['app_version'] == '2.1.37'
        assert wp['extension_version'] == mp['extension_version'] == '1.7.93.2'
        for key in ['source_files','source_files_lf','frontend_files','extension_files']:
            assert wp[key] == mp[key], key
        assert wp['target']=='x86_64-pc-windows-gnu' and mp['target']=='aarch64-apple-darwin'
        winexe = windows/'niuniu-2.1.37-windows-x64.exe'
        check_embedded(winexe,wp,ext)
        assert 'PE32+ executable' in run(['file',winexe])
        assert 'x86-64' in run(['file',windows/'WebView2Loader.dll'])
        with zipfile.ZipFile(windows/'niuniu-2.1.37-windows-x64.zip') as z:
            assert json.loads(z.read('BUILD-PROVENANCE.json')) == wp
            assert z.read(winexe.name) == winexe.read_bytes()
        run(['shasum','-a','256','-c','SHA256SUMS.txt'],cwd=windows)
        dmg = macos/'niuniu_2.1.37_aarch64.dmg'
        run(['hdiutil','verify',dmg])
        with tempfile.TemporaryDirectory(prefix='niuniu-lan-mount-') as mount:
            run(['hdiutil','attach','-readonly','-nobrowse','-mountpoint',mount,dmg])
            try:
                app = Path(mount)/'niuniu.app'
                assert run(['defaults','read',app/'Contents/Info','CFBundleShortVersionString']).strip()=='2.1.37'
                binary = app/'Contents/MacOS/niuniu'
                assert 'arm64' in run(['file',binary])
                check_embedded(binary,mp,ext)
                run(['codesign','--verify','--deep','--strict',app])
            finally:
                run(['hdiutil','detach',mount])
        for p in (ARCHIVE/'packages').rglob('*.sha256'):
            run(['shasum','-a','256','-c',p.name],cwd=p.parent)
        inputs = json.loads((EVIDENCE/'build-inputs.json').read_text())
        for relative,expected in inputs['original_resource_hashes'].items():
            source = ROOT/'ShardBrowser'/relative
            actual = {str(p.relative_to(source)):digest(p.read_bytes()) for p in source.rglob('*') if p.is_file()}
            assert actual == expected, relative
        formal = ROOT/'artifacts/archive/current'
        original = json.loads((EVIDENCE/'formal-original-hashes.json').read_text())
        actual = {str(p.relative_to(formal)):digest(p.read_bytes()) for p in formal.rglob('*') if p.is_file()}
        assert actual == original
        http_test()
        run(['git','diff','--check'])
        print(f'ARTIFACTS PASS windows=x64 macos=arm64 app=2.1.37 plugin=1.7.93.2 embedded_routes=PASS formal_preserved={len(original)}')
    finally:
        (EVIDENCE/'logs/artifact-checks.log').write_text('\n'.join(LOG))


if __name__ == '__main__':
    main()
