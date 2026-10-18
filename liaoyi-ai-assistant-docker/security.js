import crypto from "node:crypto";

export function validBearer(request,expected){
  const header=request.headers.authorization;
  if(typeof header!=="string" || header.length>4103 || !header.startsWith("Bearer "))return false;
  const provided=header.slice(7).trim();
  if(!provided || !expected)return false;
  const hash=value=>crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(hash(provided),hash(expected));
}

// 失败请求按真实TCP来源计数；不信任可伪造的X-Forwarded-For。
// 有效令牌不被共享反向代理IP上的攻击者连带锁定。
export function createAuthGuard({limit=30,windowMs=15*60*1000,maxEntries=2048,now=Date.now}={}){
  const failures=new Map();
  return (request,expected)=>{
    if(validBearer(request,expected))return {authorized:true};
    const address=request.socket.remoteAddress || "unknown",time=now();
    let item=failures.get(address);
    if(!item || time>=item.expires){
      if(!failures.has(address) && failures.size>=maxEntries)failures.delete(failures.keys().next().value);
      item={attempts:0,expires:time+windowMs};failures.set(address,item);
    }
    item.attempts++;
    return {authorized:false,attempts:item.attempts,status:item.attempts>limit?429:401,retryAfter:Math.max(1,Math.ceil((item.expires-time)/1000))};
  };
}

// 连续失败后发放一次性算术验证码；验证码只绑定真实 TCP 来源，答案不写入日志。
export function createCaptchaGuard({threshold=3,ttlMs=5*60*1000,maxEntries=2048,now=Date.now}={}){
  const states=new Map();
  const stateFor=request=>{
    const address=request.socket.remoteAddress || "unknown",time=now();
    let state=states.get(address);
    if(!state || time>=state.expires){
      if(!state && states.size>=maxEntries)states.delete(states.keys().next().value);
      state={failures:0,expires:time+15*60*1000,challenge:null};states.set(address,state);
    }
    return state;
  };
  const required=request=>stateFor(request).failures>=threshold;
  const recordFailure=request=>{const state=stateFor(request);state.failures++;return state.failures;};
  const issue=request=>{
    const state=stateFor(request),left=1+Math.floor(Math.random()*9),right=1+Math.floor(Math.random()*9),id=crypto.randomBytes(18).toString("base64url");
    state.challenge={id,answer:String(left+right),expires:now()+ttlMs};
    return {id,question:`${left} + ${right} = ?`};
  };
  const verify=(request,id,answer)=>{
    const state=stateFor(request),challenge=state.challenge;
    if(!challenge || now()>=challenge.expires || typeof id!=="string" || typeof answer!=="string" || id!==challenge.id)return false;
    const expected=Buffer.from(challenge.answer),provided=Buffer.from(answer.trim());
    const valid=expected.length===provided.length && crypto.timingSafeEqual(expected,provided);
    if(valid){state.challenge=null;state.failures=0;}
    return valid;
  };
  return {required,recordFailure,issue,verify};
}

export function allowAdminOrigin(request){
  const site=request.headers["sec-fetch-site"];
  if(site==="cross-site" || site==="same-site")return false;
  const origin=request.headers.origin;
  if(!origin)return true;
  try{
    const parsed=new URL(origin);
    const host=String(request.headers.host || "").toLowerCase();
    // If a browser sends Origin, require an exact host match even when
    // Sec-Fetch-Site says same-origin; the two headers must agree.
    return ["https:","http:"].includes(parsed.protocol) && parsed.host.toLowerCase()===host;
  }catch{return false;}
}
