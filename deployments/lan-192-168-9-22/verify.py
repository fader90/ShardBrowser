#!/usr/bin/env python3
"""Verify the current official 192 distribution without changing it or contacting services."""
from pathlib import Path
import argparse,hashlib,json,re,subprocess,sys,tempfile,zipfile
ROOT=Path(__file__).resolve().parents[2]
DEFAULT=ROOT/'artifacts/branches/192.168.9.22/archive'
VERSIONS=('2.1.40','1.7.93.3','1.6.50')
def sha(path):
 with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
def read(path):return json.loads(path.read_text())
def need(ok,message):
 if not ok:raise ValueError(message)
def run(args):
 result=subprocess.run([str(x) for x in args],capture_output=True,text=True)
 need(result.returncode==0,'Command failed: '+' '.join(map(str,args))+'\n'+result.stderr)
 return result.stdout
def file_at(archive,name):
 path=archive/name
 need(path.resolve().is_relative_to(archive.resolve()),'Release path escapes archive')
 need(path.is_file() and not path.is_symlink(),'Missing release file: '+name)
 return path
def embedded(binary,provenance,extension):
 raw=binary.read_bytes()
 need(hashlib.sha256(raw).hexdigest()==provenance['binary']['sha256'],'Binary provenance hash mismatch')
 for name,digest in provenance['extension_files'].items():
  data=file_at(extension,name).read_bytes()
  need(hashlib.sha256(data).hexdigest()==digest and data in raw,'Embedded extension mismatch: '+name)
def zip_matches(path,source):
 with zipfile.ZipFile(path) as z:
  need(z.testzip() is None,'ZIP CRC failed: '+str(path))
  expected={source.name+'/'+str(p.relative_to(source)) for p in source.rglob('*') if p.is_file()}
  need(set(z.namelist())==expected,'ZIP/source file set mismatch: '+str(path))
  for name in z.namelist():
   rel=Path(name);need('..' not in rel.parts and not rel.is_absolute(),'Invalid ZIP path')
   need(z.read(name)==(source.parent/name).read_bytes(),'ZIP/source bytes mismatch: '+name)
def main():
 parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--archive',type=Path,default=DEFAULT)
 args=parser.parse_args();archive=args.archive.resolve();release=read(archive/'RELEASE.json')
 need(release.get('status')=='official','Release status must be official')
 actual=tuple(release.get(k) for k in ['desktop_version','extension_version','service_version'])
 need(actual==VERSIONS,'Official versions must be desktop=2.1.40 extension=1.7.93.3 service=1.6.50')
 need(release.get('mode')=='B','Official release must use mode B')
 files={}
 for line in (archive/'checksums/SHA256SUMS.txt').read_text().splitlines():
  digest,name=line.split('  ',1);need(re.fullmatch('[a-f0-9]{64}',digest),'Invalid SHA256 entry')
  need(name not in files,'Duplicate SHA256 entry');files[name]=digest
  need(sha(file_at(archive,name))==digest,'SHA256 mismatch: '+name)
 actual_files={str(p.relative_to(archive)) for p in archive.rglob('*') if p.is_file()}
 need(actual_files==set(files)|{'checksums/SHA256SUMS.txt'},'Archive has unexpected files or missing checksum entries')
 need(not any(p.is_symlink() for p in archive.rglob('*')),'Official archive contains symlinks')
 need({p.name for p in archive.parent.iterdir()}=={'archive','README.md'},'Branch contains old files or directories')
 artifacts=release['artifacts']
 need(set(artifacts)=={'windows','macos','extension','service'},'Exactly four official artifact categories required')
 package_set=set()
 for item in artifacts.values():
  package=file_at(archive,item['package']);need(sha(package)==item['sha256'],'Artifact hash mismatch');package_set.add(item['package'])
 actual_packages={str(p.relative_to(archive)) for p in (archive/'packages').rglob('*') if p.suffix.lower() in ['.zip','.dmg']}
 need(actual_packages==package_set,'Old or duplicate packages remain')
 ext=archive/artifacts['extension']['source'];manifest=read(ext/'manifest.json')
 need(manifest['version']=='1.7.93.3','Wrong extension version')
 need('http://192.168.9.22/*' in manifest['host_permissions'] and 'https://fjniu.88honpay.com/*' in manifest['host_permissions'],'Missing mode B host permissions')
 settings=(ext/'deployment-settings.js').read_text();settings=json.loads(settings[settings.index('{'):settings.rindex('}')+1])
 need(settings['translationUrl']==settings['aiUrl']=='http://192.168.9.22:18999' and settings['syncUrl']=='https://fjniu.88honpay.com','Wrong mode B routes')
 need(len(settings['token'])>=24,'Missing extension deployment token')
 zip_matches(archive/artifacts['extension']['package'],ext)
 service=archive/artifacts['service']['source'];zip_matches(archive/artifacts['service']['package'],service)
 sm=read(service/'MANIFEST.json');need(sm['version']=='1.6.50','Wrong service manifest version')
 need(read(service/'package.json')['version']=='1.6.50','Wrong service package version')
 need('const SERVICE_VERSION = "1.6.50";' in (service/'server.js').read_text(),'Wrong service runtime version')
 for entry in sm['files']:need(sha(file_at(service,entry['path']))==entry['sha256'],'Service manifest mismatch: '+entry['path'])
 need({str(p.relative_to(service)) for p in service.rglob('*') if p.is_file()}=={x['path'] for x in sm['files']}|{'MANIFEST.json'},'Service manifest file set mismatch')
 need(not any(read(service/'config/runtime.json').get('secrets',{}).values()),'Service runtime contains secret overrides')
 need(not list(service.rglob('*.db')) and not list(service.rglob('*.sqlite')),'Release contains database files')
 docker=(service/'Dockerfile').read_text();need('--registry=https://registry.npmmirror.com --fetch-retries=3 --fetch-timeout=120000' in docker,'Npm download fix missing')
 need('db.prepare(\'SELECT 1\').get()' in docker,'SQLite build check missing')
 env=dict(line.split('=',1) for line in (service/'.env').read_text().splitlines() if '=' in line and not line.lstrip().startswith('#'))
 for prefix,url in [('TRANSLATION','http://192.168.9.22:18999'),('AI','http://192.168.9.22:18999'),('SYNC','https://fjniu.88honpay.com')]:
  need(env[prefix+'_DOCKER_URL']==url and env[prefix+'_DOCKER_TOKEN']==settings['token'],'Wrong mode B service mapping')
 need(env['CACHE_API_TOKEN']==settings['token'] and env['PUBLISH_PORT']=='18999','Wrong LAN authentication/port configuration')
 need(env['WORKSPACE_ID']=='default' and env['DATA_DIR']=='/app/ws-docker-niuniu-192-168-9-22-18999/data','Unexpected workspace or data path')
 need(env['COMPOSE_PROJECT_NAME']==env['CONTAINER_NAME']=='niuniu-lan-192-168-9-22-18999','Wrong project/container identity')
 wp=read(file_at(archive,artifacts['windows']['provenance']));mp=read(file_at(archive,artifacts['macos']['provenance']))
 for key in ['source_files','source_files_lf','frontend_files','extension_files']:need(wp[key]==mp[key],'Desktop build input mismatch: '+key)
 need(wp['app_version']==mp['app_version']=='2.1.40' and wp['extension_version']==mp['extension_version']=='1.7.93.3','Wrong embedded versions')
 win=file_at(archive,artifacts['windows']['binary']);embedded(win,wp,ext)
 with zipfile.ZipFile(archive/artifacts['windows']['package']) as z:
  need(z.testzip() is None,'Windows ZIP CRC failed');need(z.read(win.name)==win.read_bytes(),'Windows ZIP binary mismatch');need(json.loads(z.read('BUILD-PROVENANCE.json'))==wp,'Windows ZIP provenance mismatch')
 dmg=file_at(archive,artifacts['macos']['package']);run(['hdiutil','verify',dmg])
 with tempfile.TemporaryDirectory(prefix='192-official-dmg-') as mount:
  run(['hdiutil','attach','-readonly','-nobrowse','-mountpoint',mount,dmg])
  try:
   app=Path(mount)/'niuniu.app';need(run(['defaults','read',app/'Contents/Info','CFBundleShortVersionString']).strip()=='2.1.40','Wrong DMG app version');run(['codesign','--verify','--deep','--strict',app]);embedded(app/'Contents/MacOS/niuniu',mp,ext)
  finally:run(['hdiutil','detach',mount])
 print('OFFICIAL PASS desktop=2.1.40 extension=1.7.93.3 service=1.6.50 mode=B packages=4 obsolete=0 hashes=OK embedded=OK npmfix=OK')
if __name__=='__main__':
 try:main()
 except (ValueError,KeyError,OSError,zipfile.BadZipFile) as error:print('OFFICIAL FAIL '+str(error),file=sys.stderr);sys.exit(1)
