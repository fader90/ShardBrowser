import fs from "node:fs";
import path from "node:path";

const uid=1000,gid=1000;
function plain(file,kind){
  const stat=fs.lstatSync(file);
  if(stat.isSymbolicLink() || (kind==="directory"?!stat.isDirectory():!stat.isFile()))throw new Error("拒绝修改非普通"+(kind==="directory"?"目录":"文件")+"："+file);
  return stat;
}
function directory(file){
  fs.mkdirSync(file,{recursive:true});
  const stat=plain(file,"directory");
  if(stat.uid!==uid || stat.gid!==gid)fs.chownSync(file,uid,gid);
  // 保留原组/其他用户权限，只保证运行用户可读写及遍历。
  fs.chmodSync(file,(stat.mode&0o777)|0o700);
}
function secureFile(file){
  plain(file,"file");fs.chownSync(file,uid,gid);fs.chmodSync(file,0o600);
}
function createMissing(file,content){
  try{fs.writeFileSync(file,content,{flag:"wx",mode:0o600});}
  catch(error){if(error.code!=="EEXIST")throw error;}
}
try{
  const configPaths=[process.env.RUNTIME_CONFIG_PATH,process.env.RUNTIME_MODEL_CONFIG_PATH].filter(Boolean).map(file=>path.resolve(file));
  const root=path.resolve("/app/config/host");
  if(configPaths.some(file=>file.startsWith(root+path.sep)))directory(root);
  for(const file of configPaths){
    directory(path.dirname(file));
    if(file===path.resolve(process.env.RUNTIME_CONFIG_PATH || ".")){
      const defaults=fs.readFileSync(new URL("../runtime-defaults.json",import.meta.url),"utf8");
      createMissing(file,defaults);
    }else{
      const keys=["GEMINI_DEFAULT_TEXT_MODEL","GEMINI_DEFAULT_VOICE_MODEL","OPENAI_DEFAULT_TEXT_MODEL","OPENAI_DEFAULT_VOICE_MODEL","GEMINI_FALLBACK_TEXT_MODEL","GEMINI_FALLBACK_VOICE_MODEL","OPENAI_FALLBACK_TEXT_MODEL","OPENAI_FALLBACK_VOICE_MODEL","CACHE_DEFAULT_TTL_DAYS","CACHE_MAX_ENTRIES_PER_NAMESPACE"];
      createMissing(file,"# 缺失模型热配置文件时初始化；现有 .env 不覆盖，凭证不写入此处。\n"+keys.filter(key=>process.env[key]!==undefined && !/[\r\n]/.test(process.env[key])).map(key=>key+"="+JSON.stringify(process.env[key])).join("\n")+"\n");
    }
    secureFile(file);
    console.log(JSON.stringify({event:"config_permissions_ready",file,uid,gid}));
  }
  if(!["false","0"].includes(String(process.env.BACKUP_SNAPSHOT_ENABLED ?? "true").trim().toLowerCase())){
    const snapshots=path.resolve(process.env.BACKUP_SNAPSHOT_DIR || path.join(path.dirname(process.env.DB_PATH || "/data/cache.db"),"snapshots"));
    directory(snapshots);directory(path.join(snapshots,"events"));
  }
  const db=path.resolve(process.env.DB_PATH || "/data/cache.db");
  directory(path.dirname(db));
  for(const file of [db,db+"-wal",db+"-shm"])if(fs.existsSync(file))secureFile(file);
}catch(error){
  console.error(JSON.stringify({event:"config_initialization_failed",error:error.code || error.message}));
  process.exit(1);
}
