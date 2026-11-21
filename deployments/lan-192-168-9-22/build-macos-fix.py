#!/usr/bin/env python3
"""Build the 2.1.38 LAN Mac release using the identical fixed Windows sources."""
from pathlib import Path
import hashlib,json,os,re,shutil,subprocess,time
ROOT=Path(__file__).resolve().parents[2]
APP=ROOT/'ShardBrowser'
ARCHIVE=ROOT/'artifacts/branches/192.168.9.22/archive'
E=ARCHIVE/'verification/release-2.1.38-20261121'
OUT=ARCHIVE/'packages/desktop/macos/2.1.38-plugin-1.7.93.2'
EXT=ARCHIVE/'packages/extension/niuniu-extension'
RESOURCES=['src-tauri/browser-extension/shardx-web-assistant','src-tauri/resources/sing-box']
def hashes(root):
 return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob('*')) if p.is_file()}
def restore(src,dest):
 subprocess.run(['rsync','-a','--delete',str(src)+'/',str(dest)+'/'],check=True)
def main():
 assert not OUT.exists(),OUT
 assert json.loads((APP/'package.json').read_text())['version']=='2.1.38'
 windows=json.loads((ARCHIVE/'packages/desktop/windows/BUILD-PROVENANCE.json').read_text())
 assert windows['app_version']=='2.1.38'
 assert windows['source_files']['src-tauri/src/launch.rs']==hashlib.sha256((APP/'src-tauri/src/launch.rs').read_bytes()).hexdigest()
 before={n:hashes(APP/n) for n in RESOURCES}
 (E/'resources-before.json').write_text(json.dumps(before,indent=2)+'\n')
 for n in RESOURCES:
  backup=E/'resource-backup'/n;backup.parent.mkdir(parents=True,exist_ok=True);shutil.copytree(APP/n,backup)
 env=os.environ.copy();env['PATH']=str(Path.home()/'.nvm/versions/node/v20.19.5/bin')+':'+str(Path.home()/'.cargo/bin')+':'+env.get('PATH','')
 env.update(SHARDX_EXTENSION_SOURCE=str(EXT),SHARDX_MACOS_OUTPUT_DIR=str(OUT),NIUNIU_BUILD_TARGET='aarch64-apple-darwin')
 results=[]
 def run(args,label,cwd=APP):
  t=time.monotonic();log=E/(label+'.log')
  with log.open('w') as f:proc=subprocess.run(args,cwd=cwd,env=env,stdout=f,stderr=subprocess.STDOUT)
  result={'command':args,'cwd':str(cwd),'input_extension':str(EXT),'exit_status':proc.returncode,'seconds':round(time.monotonic()-t,2),'log':str(log)};results.append(result)
  (E/'BUILD-RESULTS.json').write_text(json.dumps(results,indent=2)+'\n')
  print(json.dumps(result),flush=True);print('\n'.join(log.read_text(errors='replace').splitlines()[-24:]),flush=True)
  proc.check_returncode()
 try:
  run(['npm','run','package:dmg'],'macos-build')
  binary=APP/'src-tauri/target/aarch64-apple-darwin/release/bundle/macos/niuniu.app/Contents/MacOS/niuniu'
  provenance=OUT/'BUILD-PROVENANCE-2.1.38.json'
  run(['node','scripts/build-provenance.mjs',str(binary),str(provenance)],'macos-provenance')
  provenance.with_name(provenance.name+'.sha256').write_text(hashlib.sha256(provenance.read_bytes()).hexdigest()+'  '+provenance.name+'\n')
  mac=json.loads(provenance.read_text())
  for key in ['source_files','source_files_lf','frontend_files','extension_files']:
   assert windows[key]==mac[key],key
  assert mac['app_version']=='2.1.38' and mac['extension_version']=='1.7.93.2'
  assert mac['target']=='aarch64-apple-darwin'
  run(['cargo','test','--offline','--lib','embedded_extension_tests','--','--nocapture'],'macos-launch-tests',APP/'src-tauri')
 finally:
  for n in RESOURCES:
   restore(E/'resource-backup'/n,APP/n);assert hashes(APP/n)==before[n]
  print('RESOURCE RESTORE PASS original development extension and Mac proxy engine hashes unchanged',flush=True)
 print('MACOS BUILD PASS desktop=2.1.38 plugin=1.7.93.2 source_matches_windows=YES',flush=True)
if __name__=='__main__':main()
