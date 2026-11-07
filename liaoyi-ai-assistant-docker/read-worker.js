import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import Database from 'better-sqlite3';
import {createStore} from './store.js';
import {createAdminStore} from './admin-store.js';
const unavailable=()=>Object.assign(new Error('数据查询繁忙，请稍后重试。'),{statusCode:503});
export class ReadWorker {
  constructor(file,workspace){
    this.pending=new Map();this.next=0;this.worker=new Worker(new URL(import.meta.url),{workerData:{file,workspace}});
    this.worker.on('message',({id,result,error})=>{const p=this.pending.get(id);if(!p)return;this.pending.delete(id);if(error)p.reject(Object.assign(new Error(error.message),{statusCode:error.statusCode}));else p.resolve(result);});
    this.worker.on('error',()=>this.fail());this.worker.on('exit',()=>{this.closed=true;this.fail();});
  }
  fail(){for(const p of this.pending.values())p.reject(unavailable());this.pending.clear();}
  query(method,args=[]){
    if(this.closed || this.pending.size>=8)return Promise.reject(unavailable());
    return new Promise((resolve,reject)=>{const id=++this.next;this.pending.set(id,{resolve,reject});this.worker.postMessage({id,method,args});});
  }
  close(){this.closed=true;this.fail();return this.worker.terminate();}
}
if(!isMainThread){
  const db=new Database(workerData.file,{readonly:true,fileMustExist:true,timeout:5000});
  const store=createStore(db,workerData.workspace),admin=createAdminStore(db,workerData.workspace,store);
  db.pragma('query_only=ON');
  parentPort.on('message',({id,method,args})=>{
    try{
      let result;
      if(method==='publicChats')result=store.chats(...args);
      else if(method==='publicMessages')result=store.messages(...args);
      else if(method==='lookupChats')result=store.lookupChats(...args);
      else if(method==='lookupHistory')result=db.transaction(()=>{
        const [query,limit,currentAccount,preferredChat]=args,found=store.lookupChats(query,limit);
        const previous=found.matches.filter(item=>item.accountId!==currentAccount);
        const candidates=previous.length?previous:found.matches;
        const selected=candidates.find(item=>item.chatId===preferredChat)||candidates[0];
        return {...found,...(selected?{history:{accountId:selected.accountId,...store.messages(selected.accountId,selected.chatId,0,{latest:true})}}:{})};
      })();
      else if(['overview','accounts','chats','customers','customer','messages','messageHistory'].includes(method))result=admin[method](...args);
      else throw Object.assign(new Error('查询接口不存在'),{statusCode:400});
      parentPort.postMessage({id,result});
    }catch(error){parentPort.postMessage({id,error:{message:error.statusCode?error.message:'读取备份失败',statusCode:error.statusCode || 500}});}
  });
}
