#!/usr/bin/env python3
"""Build and verify LAN connectivity hotfix packages without overwriting releases."""
from pathlib import Path
import hashlib,json,os,shutil,subprocess,time
ROOT=Path(__file__).resolve().parents[2]
APP=ROOT/'ShardBrowser'
ARCHIVE=ROOT/'artifacts/branches/192.168.9.22/archive'
E=ARCHIVE/'verification/mode-b-2.1.40'
EXT=ARCHIVE/'packages/extension/1.7.93.3-mode-b/niuniu-extension'
RESOURCES=['src-tauri/browser-extension/shardx-web-assistant','src-tauri/resources/sing-box']
VERSION='2.1.40'
def hashes(root):
 return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob('*')) if p.is_file()}
def restore(src,dest):
 subprocess.run(['rsync','-a','--delete',str(src)+'/',str(dest)+'/'],check=True)
def main():
 windows=ARCHIVE/'packages/desktop/windows'/f'{VERSION}-plugin-1.7.93.3'
 macos=ARCHIVE/'packages/desktop/macos'/f'{VERSION}-plugin-1.7.93.3'
 assert not windows.exists() and not macos.exists()
 assert json.loads((APP/'package.json').read_text())['version']==VERSION
 before={n:hashes(APP/n) for n in RESOURCES}
 (E/'resources-before.json').write_text(json.dumps(before,indent=2)+'\n')
 for n in RESOURCES:
  dest=E/'resource-backup'/n;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copytree(APP/n,dest)
 old=json.loads((ARCHIVE/'packages/desktop/windows/BUILD-PROVENANCE.json').read_text())
 cached=APP/'src-tauri/target/x86_64-pc-windows-gnu/release/resources/sing-box'
 assert hashes(cached)==old['proxy_engine_files']
 env=os.environ.copy();env['PATH']=str(Path.home()/'.nvm/versions/node/v20.19.5/bin')+':'+str(Path.home()/'.cargo/bin')+':'+env.get('PATH','')
 env.update(SHARDX_EXTENSION_SOURCE=str(EXT),SHARDX_WINDOWS_OUTPUT_DIR=str(windows),SHARDX_MACOS_OUTPUT_DIR=str(macos))
 records=[]
 def run(cmd,label,cwd=APP):
  log=E/(label+'.log');started=time.monotonic()
  with log.open('w') as f:p=subprocess.run(cmd,cwd=cwd,env=env,stdout=f,stderr=subprocess.STDOUT)
  records.append({'command':cmd,'cwd':str(cwd),'input_extension':str(EXT),'exit_status':p.returncode,'seconds':round(time.monotonic()-started,2),'log':str(log)})
  (E/'BUILD-RESULTS.json').write_text(json.dumps(records,indent=2)+'\n')
  print(json.dumps(records[-1]),flush=True)
  print('\n'.join(log.read_text(errors='replace').splitlines()[-16:]),flush=True)
  p.check_returncode()
 try:
  restore(cached,APP/RESOURCES[1]);run(['npm','run','package:win'],'windows-build')
  restore(E/'resource-backup'/RESOURCES[1],APP/RESOURCES[1])
  env['NIUNIU_BUILD_TARGET']='aarch64-apple-darwin'
  run(['npm','run','package:dmg'],'macos-build')
  binary=APP/'src-tauri/target/aarch64-apple-darwin/release/bundle/macos/niuniu.app/Contents/MacOS/niuniu'
  prov=macos/f'BUILD-PROVENANCE-{VERSION}.json'
  run(['node','scripts/build-provenance.mjs',str(binary),str(prov)],'macos-provenance')
  prov.with_name(prov.name+'.sha256').write_text(hashlib.sha256(prov.read_bytes()).hexdigest()+'  '+prov.name+'\n')
  wp=json.loads((windows/'BUILD-PROVENANCE.json').read_text());mp=json.loads(prov.read_text())
  for k in ['source_files','source_files_lf','frontend_files','extension_files']:assert wp[k]==mp[k],k
  assert wp['app_version']==mp['app_version']==VERSION
  assert wp['extension_version']==mp['extension_version']=='1.7.93.3'
  run(['cargo','test','--offline','--lib','launch::','--','--nocapture'],'native-launch-tests',APP/'src-tauri')
 finally:
  for n in RESOURCES:
   restore(E/'resource-backup'/n,APP/n);assert hashes(APP/n)==before[n]
  print('RESOURCE RESTORE PASS original development extension and platform engines unchanged',flush=True)
 print('BUILD PASS desktop=2.1.40 platforms=Windows-x64,Mac-arm64 plugin=1.7.93.3 sources=IDENTICAL',flush=True)
if __name__=='__main__':main()
