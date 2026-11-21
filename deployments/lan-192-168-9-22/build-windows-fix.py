#!/usr/bin/env python3
"""Build the LAN Windows launcher hotfix, preserving all previous releases."""
from pathlib import Path
import hashlib,json,os,re,shutil,subprocess,sys,time
ROOT=Path(__file__).resolve().parents[2]
APP=ROOT/'ShardBrowser'
ARCHIVE=ROOT/'artifacts/branches/192.168.9.22/archive'
E=ARCHIVE/'verification/windows-extension-name-20261121'
OUT=ARCHIVE/'packages/desktop/windows/2.1.38-plugin-1.7.93.2'
EXT=ARCHIVE/'packages/extension/niuniu-extension'
RESOURCE_PATHS=['src-tauri/browser-extension/shardx-web-assistant','src-tauri/resources/sing-box']
def hashes(root):
 return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob('*')) if p.is_file()}
def restore(src,dest):
 subprocess.run(['rsync','-a','--delete',str(src)+'/',str(dest)+'/'],check=True)
def verify_existing():
 prov=json.loads((OUT/'BUILD-PROVENANCE.json').read_text())
 old=json.loads((ARCHIVE/'packages/desktop/windows/BUILD-PROVENANCE.json').read_text())
 runtime={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in EXT.iterdir()
          if p.is_file() and re.search(r'\.(?:css|gif|html|jpe?g|js|json|png|svg|ttf|txt|webp|woff2?)$',p.name,re.I)}
 assert prov['app_version']=='2.1.38' and prov['extension_version']=='1.7.93.2'
 assert prov['extension_files']==runtime
 assert prov['proxy_engine_files']==old['proxy_engine_files']
 launch='src-tauri/src/launch.rs'
 assert prov['source_files'][launch]==hashlib.sha256((APP/launch).read_bytes()).hexdigest()
 exe=OUT/prov['binary']['name']
 assert hashlib.sha256(exe.read_bytes()).hexdigest()==prov['binary']['sha256']
 subprocess.run(['shasum','-a','256','-c','SHA256SUMS.txt'],cwd=OUT,check=True)
 subprocess.run(['unzip','-t',str(OUT/'niuniu-2.1.38-windows-x64.zip')],check=True)
 print('VERIFY PASS app=2.1.38 plugin=1.7.93.2 runtime-files=18 source-hash=OK PE=OK ZIP=OK',flush=True)
def main():
 assert not OUT.exists(),OUT
 assert json.loads((APP/'package.json').read_text())['version']=='2.1.38'
 assert json.loads((EXT/'manifest.json').read_text())['name']=='niuniu · 192.168.9.22'
 old=json.loads((ARCHIVE/'packages/desktop/windows/BUILD-PROVENANCE.json').read_text())
 cached=APP/'src-tauri/target/x86_64-pc-windows-gnu/release/resources/sing-box'
 assert hashes(cached)==old['proxy_engine_files']
 before={n:hashes(APP/n) for n in RESOURCE_PATHS}
 for n in RESOURCE_PATHS:
  d=E/'resource-backup'/n;d.parent.mkdir(parents=True,exist_ok=True);shutil.copytree(APP/n,d)
 env=os.environ.copy();env['PATH']=str(Path.home()/'.nvm/versions/node/v20.19.5/bin')+':'+env.get('PATH','')
 env['SHARDX_EXTENSION_SOURCE']=str(EXT);env['SHARDX_WINDOWS_OUTPUT_DIR']=str(OUT)
 t=time.monotonic();log=E/'windows-build.log'
 try:
  restore(cached,APP/RESOURCE_PATHS[1])
  with log.open('w') as f:p=subprocess.run(['npm','run','package:win'],cwd=APP,env=env,stdout=f,stderr=subprocess.STDOUT)
  result={'command':'npm run package:win','input_extension':str(EXT),'exit_status':p.returncode,'seconds':round(time.monotonic()-t,2),'log':str(log)}
  (E/'BUILD-RESULT.json').write_text(json.dumps(result,indent=2)+'\n')
  print(json.dumps(result),flush=True)
  print('\n'.join(log.read_text(errors='replace').splitlines()[-35:]),flush=True)
  p.check_returncode()
  verify_existing()
 finally:
  for n in RESOURCE_PATHS:
   restore(E/'resource-backup'/n,APP/n)
   assert hashes(APP/n)==before[n]
  print('RESOURCE RESTORE PASS original extension and proxy engine hashes unchanged',flush=True)
 print('WINDOWS HOTFIX BUILD PASS',OUT,flush=True)
if __name__=='__main__':
 if sys.argv[1:]==['--verify-existing']:verify_existing()
 else:main()
