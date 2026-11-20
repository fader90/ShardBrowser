#!/usr/bin/env python3
"""Run release regressions against packaged runtime, not the old development plugin."""
from pathlib import Path
import os
import shutil
import subprocess
from prepare import ARCHIVE, EVIDENCE, ROOT, URL, token


def main():
    runtime = ARCHIVE/'packages/extension/niuniu-extension'
    production_tests = ROOT/'artifacts/verification/voice-composer-enter-1.7.93/source'
    regression = EVIDENCE/'regression-source'
    if not regression.exists():
        shutil.copytree(production_tests,regression,ignore=shutil.ignore_patterns('node_modules','__pycache__'))
    for p in runtime.iterdir():
        if p.is_file():
            shutil.copy2(p,regression/p.name)
    defaults = regression/'tests/defaults.test.cjs'
    source = (production_tests/'tests/defaults.test.cjs').read_text()
    source = source.replace('http://10.0.0.22:8999',URL).replace('https://browser.88honpay.com',URL)
    source = source.replace('944dac6d-e9b5-40c0-bb21-2b3bb9975b28',token())
    source = source.replace(r'/browser\.88honpay\.com/',r'/192\.168\.9\.22:18999/')
    defaults.write_text(source)
    server = ARCHIVE/'packages/services/ai-docker/liaoyi-ai-assistant-docker'
    reference = EVIDENCE/'liaoyi-ai-assistant-docker'
    if not reference.exists():
        reference.symlink_to(server,target_is_directory=True)
    service_regression = EVIDENCE/'service-regression'
    service_regression.mkdir(exist_ok=True)
    for p in server.iterdir():
        dest = service_regression/p.name
        if p.name != '.env' and not dest.exists():
            dest.symlink_to(p,target_is_directory=p.is_dir())
    node_modules = service_regression/'node_modules'
    if not node_modules.exists():
        node_modules.symlink_to(ROOT/'liaoyi-ai-assistant-docker/node_modules',target_is_directory=True)
    tests = service_regression/'tests'
    if not tests.exists():
        shutil.copytree(ROOT/'liaoyi-ai-assistant-docker/tests',tests)
    customer_test = tests/'customer-tags.test.js'
    # Existing harness extracts individual production functions. Load the dependency
    # introduced by the original customer-editor fix instead of faking it with a stub.
    source = (ROOT/'liaoyi-ai-assistant-docker/tests/customer-tags.test.js').read_text()
    customer_test.write_text(source.replace("['canonicalSyncJid'","['customerStorageReady','canonicalSyncJid'"))
    env = os.environ.copy()
    env['NODE_PATH'] = '/tmp/shardx-test-deps/node_modules:/Users/macbock/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules'
    env['EXTENSION_TEST_PATH'] = str(runtime)
    logs = EVIDENCE/'logs'
    logs.mkdir(exist_ok=True)
    def run(command,cwd,name,options=None):
        effective = dict(env,**(options or {}))
        with (logs/name).open('w') as output:
            result = subprocess.run(command,cwd=cwd,env=effective,stdout=output,stderr=subprocess.STDOUT)
        tail = '\n'.join((logs/name).read_text().splitlines()[-10:])
        print(name+'\n'+tail,flush=True)
        result.check_returncode()
    plugin_tests = ['composer-send','composer-wait','composer-scroll','voice-discovery','voice-source','defaults']
    run(['/Users/macbock/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node','--test',
        *[str(regression/'tests'/f'{name}.test.cjs') for name in plugin_tests]],ROOT,'extension-tests.log')
    run(['/Users/macbock/.nvm/versions/node/v22.21.1/bin/node','--test',
        *['tests/'+name+'.test.js' for name in ['connections','integration','customer-tags','security','translation-defaults']]],
        service_regression,'service-tests.log',{'NODE_OPTIONS':'--preserve-symlinks --preserve-symlinks-main'})


if __name__ == '__main__':
    main()
