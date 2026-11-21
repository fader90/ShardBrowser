#!/usr/bin/env python3
"""Build an independent complete Mode B package with the npm-download fix."""
from pathlib import Path
import difflib,hashlib,json,shutil,stat,zipfile
ROOT=Path(__file__).resolve().parents[2]
A=ROOT/'artifacts/branches/192.168.9.22/archive'
SOURCE=A/'packages/services/ai-docker/1.6.50-mode-b-full'
OUT=A/'packages/services/ai-docker/1.6.50-mode-b-full-npmfix'
E=A/'verification/full-service-1.6.50-npmfix'
def sha(data):return hashlib.sha256(data).hexdigest()
def main():
 assert not OUT.exists(), 'Existing output is preserved; choose a new output directory'
 original=SOURCE/'ai-server-1.6.50-mode-b-full.zip'
 with zipfile.ZipFile(original) as z:
  assert z.testzip() is None
  baseline={n:z.read(n) for n in z.namelist()}
  assert all(n.startswith('liaoyi-ai-assistant-docker/') and '..' not in Path(n).parts for n in baseline)
 files=dict(baseline);prefix='liaoyi-ai-assistant-docker/'
 before=files[prefix+'Dockerfile']
 after=(ROOT/'liaoyi-ai-assistant-docker/Dockerfile').read_bytes()
 old=b'RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund'
 new=b'RUN npm ci --registry=https://registry.npmmirror.com --fetch-retries=3 --fetch-timeout=120000 --omit=dev --ignore-scripts --no-audit --no-fund'
 assert before.count(old)==1 and before.replace(old,new)==after
 assert sha(before)==(E/'original.sha256').read_text().split()[0]
 files[prefix+'Dockerfile']=after
 files[prefix+'npm-download-fix.md']=('''# npm下载修复版 · 服务1.6.50 · 模式B

此版只修改Dockerfile的依赖安装源、重试次数和超时：
--registry=https://registry.npmmirror.com --fetch-retries=3 --fetch-timeout=120000
package.json、package-lock.json、所有依赖版本和integrity均未改变；SQLite自检保留，TLS校验保留。
.env、runtime.json、Compose、项目名、端口和数据路径与原完整包逐字节相同。

已部署服务只需替换Dockerfile；保留现有.env和config/runtime.json，以及原DATA_DIR和WORKSPACE_ID。无需重传完整包。
在含Dockerfile/docker-compose.yml的服务目录执行：
```
docker compose -p niuniu-lan-192-168-9-22-18999 build --pull=false niuniu-lan-18999 &&
docker compose -p niuniu-lan-192-168-9-22-18999 up -d --force-recreate --no-deps niuniu-lan-18999
curl -f http://127.0.0.1:18999/health
```
不需要升级npm、不清理Docker缓存、不删除任何卷。
本机已运行实际npm下载、锁文件和SQLite验证；飞牛Linux整镜像构建须以目标机执行结果为准。
''').encode()
 manifest=json.loads(files[prefix+'MANIFEST.json'])
 manifest['variant']='mode-b-full-npmfix'
 manifest['files']=[{'path':name[len(prefix):],'bytes':len(data),'sha256':sha(data)} for name,data in sorted(files.items()) if name!=prefix+'MANIFEST.json']
 files[prefix+'MANIFEST.json']=(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode()
 OUT.mkdir(parents=True)
 target=OUT/'ai-server-1.6.50-mode-b-full-npmfix.zip'
 with zipfile.ZipFile(target,'w',zipfile.ZIP_DEFLATED,compresslevel=9) as z:
  for name,data in sorted(files.items()):
   info=zipfile.ZipInfo(name);info.create_system=3
   mode=0o755 if name.endswith('.sh') or name.endswith('/deploy-isolated.py') else 0o600 if name.endswith('/.env') else 0o644
   info.external_attr=(stat.S_IFREG|mode)<<16;z.writestr(info,data,compress_type=zipfile.ZIP_DEFLATED,compresslevel=9)
 with zipfile.ZipFile(target) as z:
  assert z.testzip() is None
  for name,data in files.items():assert z.read(name)==data,name
  for name,data in baseline.items():
   if name not in [prefix+'Dockerfile',prefix+'MANIFEST.json']:assert z.read(name)==data,name
  z.extractall(OUT/'extracted')
 target.with_suffix('.zip.sha256').write_text(sha(target.read_bytes())+'  '+target.name+'\n')
 (E/'MODIFIED_FILE.Dockerfile').write_bytes(after)
 (E/'DIFF_FILE.patch').write_text(''.join(difflib.unified_diff(before.decode().splitlines(True),after.decode().splitlines(True),fromfile='baseline/Dockerfile',tofile='modified/Dockerfile')))
 record={'source_package':str(original),'source_sha256':sha(original.read_bytes()),'package':str(target),'package_sha256':sha(target.read_bytes()),'files':len(files),'bytes':target.stat().st_size,'preserved_files':len(baseline)-2,'changes':['Dockerfile','MANIFEST.json','npm-download-fix.md'],'assertions':['old-package-preserved','env-runtime-compose-lock-byte-identical','zip-crc-pass','manifest-hashes-match']}
 (E/'PACKAGE-RESULT.json').write_text(json.dumps(record,indent=2)+'\n')
 print('PACKAGE PASS files='+str(len(files))+' preserved='+str(len(baseline)-2)+' env/runtime/compose/lock=UNCHANGED')
 print(str(target))
if __name__=='__main__':main()
