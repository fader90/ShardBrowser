// Immutable gzip-compressed content-addressed blocks; no incremental dependency chain.
import fs from 'node:fs';
import {promises as fsp} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {gzip,gunzip} from 'node:zlib';
import {promisify} from 'node:util';
const compress=promisify(gzip),decompress=promisify(gunzip);
export const CHUNK_FORMAT='niuniu-sqlite-chunks-v2';
export const CHUNK_BYTES=256*1024;
const hash=value=>createHash('sha256').update(value).digest('hex');
export function validateChunks(manifest){
 if(manifest.format!==CHUNK_FORMAT || manifest.objectStore!=='../objects' || manifest.chunkSize!==CHUNK_BYTES || !/^[a-f0-9]{64}$/.test(manifest.sha256 || '') || !Number.isSafeInteger(manifest.databaseBytes) || manifest.databaseBytes<1 || !Array.isArray(manifest.chunks) || manifest.chunks.length!==Math.ceil(manifest.databaseBytes/CHUNK_BYTES))throw Error('Invalid chunk snapshot manifest');
 let total=0;
 for(const [i,chunk] of manifest.chunks.entries()){
  if(!/^[a-f0-9]{64}$/.test(chunk.sha256 || '') || !Number.isSafeInteger(chunk.bytes) || chunk.bytes<1 || chunk.bytes>CHUNK_BYTES || (i<manifest.chunks.length-1 && chunk.bytes!==CHUNK_BYTES) || !Number.isSafeInteger(chunk.compressedBytes) || chunk.compressedBytes<1 || chunk.compressedBytes>CHUNK_BYTES+1024)throw Error('Invalid chunk descriptor');
  total+=chunk.bytes;
 }
 if(total!==manifest.databaseBytes)throw Error('Invalid chunk byte count');
}
export function chunkPath(bundle,sha){
 if(!/^[a-f0-9]{64}$/.test(sha))throw Error('Invalid chunk SHA256');
 return path.join(path.dirname(path.resolve(bundle)),'objects',sha.slice(0,2),sha+'.gz');
}
export function syncFile(file){const fd=fs.openSync(file,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function directory(file){fs.mkdirSync(file,{recursive:true,mode:0o700});if(!fs.lstatSync(file).isDirectory())throw Error('Invalid object directory');}
async function readChunk(bundle,chunk){
 const file=chunkPath(bundle,chunk.sha256),stat=await fsp.lstat(file);
 if(!stat.isFile() || stat.size>CHUNK_BYTES+1024 || stat.size!==chunk.compressedBytes)throw Error('Snapshot chunk size/type mismatch');
 let bytes;
 try{bytes=await decompress(await fsp.readFile(file),{maxOutputLength:CHUNK_BYTES});}
 catch(error){throw new Error('Snapshot chunk integrity mismatch',{cause:error});}
 if(bytes.length!==chunk.bytes || hash(bytes)!==chunk.sha256)throw Error('Snapshot chunk SHA-256 mismatch');
 return bytes;
}
export async function chunkDatabase(bundle,file){
 const chunks=[],source=await fsp.open(file,'r'),full=createHash('sha256');let databaseBytes=0,addedBytes=0;
 try{
  const buffer=Buffer.alloc(CHUNK_BYTES);
  for(;;){
   // Fill each fixed-size block even if the filesystem returns a short read.
   let used=0;while(used<buffer.length){const {bytesRead}=await source.read(buffer,used,buffer.length-used,null);if(!bytesRead)break;used+=bytesRead;}
   if(!used)break;
   const bytes=buffer.subarray(0,used),sha256=hash(bytes),file=chunkPath(bundle,sha256);
   full.update(bytes);databaseBytes+=used;
   let compressedBytes;
   if(fs.existsSync(file)){
    compressedBytes=fs.lstatSync(file).size;await readChunk(bundle,{sha256,bytes:used,compressedBytes});
   }else{
    const compressed=await compress(bytes,{level:6});compressedBytes=compressed.length;
    const root=path.dirname(path.dirname(file));directory(root);directory(path.dirname(file));
    const temp=file+'.partial-'+randomUUID();
    try{
     await fsp.writeFile(temp,compressed,{mode:0o600,flag:'wx'});syncFile(temp);
     try{await fsp.link(temp,file);addedBytes+=compressedBytes;}
     catch(error){if(error.code!=='EEXIST')throw error;compressedBytes=fs.lstatSync(file).size;await readChunk(bundle,{sha256,bytes:used,compressedBytes});}
     syncFile(path.dirname(file));syncFile(root);
    }finally{await fsp.unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
   }
   chunks.push({sha256,bytes:used,compressedBytes});
  }
 }finally{await source.close();}
 return {objectStore:'../objects',chunkSize:CHUNK_BYTES,databaseBytes,chunks,sha256:full.digest('hex'),addedBytes};
}
export async function materializeChunks(bundle,manifest,target){
 validateChunks(manifest);const full=createHash('sha256');let total=0;
 const output=await fsp.open(target,'wx',0o600);
 try{
  for(const chunk of manifest.chunks){const bytes=await readChunk(bundle,chunk);full.update(bytes);total+=bytes.length;await output.writeFile(bytes);}
  if(total!==manifest.databaseBytes || full.digest('hex')!==manifest.sha256)throw Error('Snapshot SHA-256 mismatch');
  await output.sync();
 }finally{await output.close();}
}
