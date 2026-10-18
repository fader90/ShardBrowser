// 在容器内运行：node scripts/check-config.mjs；只输出权限、字段名和错误分类。
import fs from "node:fs";
import {validateConfig} from "../runtime-config.js";
for(const [kind,file] of [["业务配置",process.env.RUNTIME_CONFIG_PATH],["模型配置",process.env.RUNTIME_MODEL_CONFIG_PATH]]){
  if(!file){console.log(kind+"：未设置路径");continue;}
  try{
    const stat=fs.statSync(file);
    console.log(kind+"："+JSON.stringify({path:file,uid:stat.uid,gid:stat.gid,mode:(stat.mode&0o777).toString(8),containerUid:process.getuid?.(),isFile:stat.isFile()}));
    const raw=fs.readFileSync(file,"utf8");
    if(kind==="业务配置"){
      let config;try{config=JSON.parse(raw);}catch{console.log("错误：INVALID_JSON（检查逗号、双引号、编码；不输出文件内容）");continue;}
      try{validateConfig(config);console.log("业务配置校验通过");}
      catch(error){console.log("业务字段校验失败："+error.message);}
    }else console.log("模型文件可读；请通过管理台模型配置区查看热字段校验结果。");
  }catch(error){console.log(kind+"读取失败："+(error.code || "UNKNOWN")+"；检查路径、挂载和容器运行用户权限。");}
}
