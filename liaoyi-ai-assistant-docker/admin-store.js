import { canonicalJid, messageSearch } from "./store.js";

const privateRecord=row=>row?{value:JSON.parse(row.value),revision:row.revision,updatedAt:row.updated_at}:{value:{},revision:0,updatedAt:null};

// Kept outside customer_records: these values never enter plugin sync or chat APIs.
export function createAdminWriter(db, workspace) {
  const get=db.prepare("SELECT * FROM admin_private_records WHERE workspace=? AND account=? AND chat=?");
  const put=db.prepare(`INSERT INTO admin_private_records VALUES(?,?,?,?,?,?) ON CONFLICT(workspace,account,chat)
    DO UPDATE SET value=excluded.value,revision=excluded.revision,updated_at=excluded.updated_at`);
  const save=db.transaction((body,customer)=>{
    const account=canonicalJid(body.accountId),chat=customer?canonicalJid(body.chatId):"";
    const exists=customer
      ? db.prepare(`SELECT 1 FROM chat_conversations WHERE workspace=? AND account=? AND chat=?
          UNION SELECT 1 FROM customer_records WHERE workspace=? AND account=? AND record_key=? AND deleted=0`).get(workspace,account,chat,workspace,account,"contact:"+chat)
      : db.prepare(`SELECT 1 FROM chat_conversations WHERE workspace=? AND account=?
          UNION SELECT 1 FROM customer_records WHERE workspace=? AND account=? AND record_key LIKE 'contact:%' AND deleted=0`).get(workspace,account,workspace,account);
    if(!exists)throw Object.assign(new Error(customer?"客户不存在":"登录账号不存在"),{statusCode:404});
    const value=body.value,limits=customer?{name:200,phone:100,note:10000,stage:200,intent:200,source:200,tags:1000}:{note:2000};
    if(!value || typeof value!=="object" || Array.isArray(value) || Object.keys(value).some(key=>!Object.hasOwn(limits,key) && !(customer && key==="important")))throw Object.assign(new Error("后台私有资料字段无效"),{statusCode:400});
    const clean={};
    for(const [key,limit] of Object.entries(limits)){
      if(value[key]!==undefined && (typeof value[key]!=="string" || value[key].length>limit))throw Object.assign(new Error("后台私有资料字段无效："+key),{statusCode:400});
      clean[key]=(value[key] || "").trim();
    }
    if(customer){
      if(value.important!==undefined && typeof value.important!=="boolean")throw Object.assign(new Error("重点客户必须为开关值"),{statusCode:400});
      clean.important=value.important===true;
    }
    if(!Number.isSafeInteger(body.baseRevision) || body.baseRevision<0)throw Object.assign(new Error("缺少有效的资料版本"),{statusCode:400});
    const current=privateRecord(get.get(workspace,account,chat));
    if(body.baseRevision!==current.revision)throw Object.assign(new Error("资料已由其他管理页面修改，请关闭编辑窗口、刷新数据后重试。"),{statusCode:409});
    put.run(workspace,account,chat,JSON.stringify(clean),current.revision+1,Date.now());
    return {privateRecord:privateRecord(get.get(workspace,account,chat))};
  });
  return {account:body=>save(body,false),customer:body=>save(body,true)};
}

// Management views, always restricted to this deployment's workspace.
export function createAdminStore(db, workspace, store) {
  const accounts = `SELECT account FROM chat_conversations WHERE workspace=@workspace
    UNION SELECT account FROM customer_records WHERE workspace=@workspace AND deleted=0 AND record_key LIKE 'contact:%'`;
  function options(value = {}) {
    const query=value.query ?? "", after=value.after ?? "";
    if(typeof query!=="string" || query.length>300 || typeof after!=="string" || after.length>250)throw Object.assign(new Error("查询参数无效"),{statusCode:400});
    const phone=/^\+?[\d\s().-]+$/.test(query) ? query.replace(/\D/g,"") : "";
    return {workspace,query:query.trim(),phone,after};
  }
  const customerRows=`WITH identities AS (
    SELECT chat AS chatId FROM chat_conversations WHERE workspace=@workspace AND account=@account
    UNION SELECT substr(record_key,9) AS chatId FROM customer_records WHERE workspace=@workspace AND account=@account AND record_key LIKE 'contact:%' AND deleted=0
    UNION SELECT substr(record_key,9) AS chatId FROM customer_records p WHERE workspace=@workspace AND account=@account AND record_key LIKE 'contact:%' AND deleted=1
      AND EXISTS(SELECT 1 FROM chat_conversations c WHERE c.workspace=p.workspace AND c.account=p.account AND c.chat=substr(p.record_key,9))
  ), customers AS (
    SELECT i.chatId, COALESCE(NULLIF(trim(json_extract(p.value,'$.name')),''),NULLIF(c.name,''),i.chatId) AS name,
      json_extract(p.value,'$.name') AS profileName,c.name AS backupName,
      p.record_key IS NOT NULL AND p.deleted=0 AS hasProfile,c.chat IS NOT NULL AS hasBackup,
      p.updated_at AS profileUpdatedAt,c.updated_at AS updatedAt,
      p.value AS profileValue,
      CASE WHEN p.record_key IS NOT NULL AND p.deleted=1 THEN 'profile-deleted'
        WHEN p.record_key IS NOT NULL AND c.chat IS NOT NULL THEN 'linked'
        WHEN p.record_key IS NOT NULL THEN 'profile-only' ELSE 'backup-only' END AS associationStatus,
      CASE WHEN p.deleted=0 AND trim(COALESCE(json_extract(p.value,'$.name'),''))<>'' AND trim(COALESCE(c.name,''))<>''
        AND trim(json_extract(p.value,'$.name'))<>trim(c.name) THEN 1 ELSE 0 END AS nameMismatch
    FROM identities i
    LEFT JOIN customer_records p ON p.workspace=@workspace AND p.account=@account AND p.record_key='contact:' || i.chatId
    LEFT JOIN chat_conversations c ON c.workspace=@workspace AND c.account=@account AND c.chat=i.chatId
  )`;
  return {
    overview() {
      const revision=db.prepare("SELECT COALESCE(SUM(revision),0) AS n FROM customer_sequences WHERE workspace=?").get(workspace).n;
      return {workspace,customerRevision:revision,privateRevision:db.prepare("SELECT COALESCE(SUM(revision),0) AS n FROM admin_private_records WHERE workspace=?").get(workspace).n,
        accountCount:db.prepare(`SELECT COUNT(*) AS n FROM (${accounts})`).get({workspace}).n,
        conversationCount:db.prepare("SELECT COUNT(*) AS n FROM chat_conversations WHERE workspace=?").get(workspace).n,
        messageCount:db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE workspace=?").get(workspace).n,
        customerCount:db.prepare("SELECT COUNT(*) AS n FROM customer_records WHERE workspace=? AND deleted=0 AND record_key LIKE 'contact:%'").get(workspace).n,
        lastBackupAt:db.prepare("SELECT MAX(updated_at) AS at FROM chat_conversations WHERE workspace=?").get(workspace).at,
      };
    },
    accounts(value = {}) {
      const params=options(value);
      const where=`(@query='' OR instr(lower(a.account),lower(@query))>0 OR (@phone<>'' AND instr(a.account,@phone)>0)
        OR EXISTS(SELECT 1 FROM admin_private_records n WHERE n.workspace=@workspace AND n.account=a.account AND instr(lower(n.value),lower(@query))>0)
        OR EXISTS(SELECT 1 FROM chat_conversations c WHERE c.workspace=@workspace AND c.account=a.account
          AND (instr(lower(c.name || ' ' || c.chat),lower(@query))>0 OR (@phone<>'' AND instr(c.chat,@phone)>0)))
        OR EXISTS(SELECT 1 FROM customer_records p WHERE p.workspace=@workspace AND p.account=a.account AND p.deleted=0 AND p.record_key LIKE 'contact:%'
          AND (instr(lower(COALESCE(json_extract(p.value,'$.name'),'') || ' ' || COALESCE(json_extract(p.value,'$.note'),'') || ' ' || p.record_key),lower(@query))>0
            OR (@phone<>'' AND instr(p.record_key,@phone)>0))))`;
      const rows=db.prepare(`WITH accounts AS (${accounts}) SELECT a.account AS accountId,
        COALESCE((SELECT json_extract(n.value,'$.note') FROM admin_private_records n WHERE n.workspace=@workspace AND n.account=a.account AND n.chat=''),'') AS privateNote,
        COALESCE((SELECT n.revision FROM admin_private_records n WHERE n.workspace=@workspace AND n.account=a.account AND n.chat=''),0) AS privateRevision,
        (SELECT COUNT(*) FROM chat_conversations c WHERE c.workspace=@workspace AND c.account=a.account) AS conversationCount,
        (SELECT COUNT(*) FROM chat_messages m WHERE m.workspace=@workspace AND m.account=a.account) AS messageCount,
        (SELECT COUNT(*) FROM customer_records r WHERE r.workspace=@workspace AND r.account=a.account AND r.deleted=0 AND r.record_key LIKE 'contact:%') AS customerCount,
        (SELECT MAX(updated_at) FROM chat_conversations c WHERE c.workspace=@workspace AND c.account=a.account) AS lastBackupAt
        FROM accounts a WHERE ${where} AND a.account>@after ORDER BY a.account LIMIT 101`).all(params);
      const total=db.prepare(`WITH accounts AS (${accounts}) SELECT COUNT(*) AS n FROM accounts a WHERE ${where}`).get({workspace,query:params.query,phone:params.phone}).n;
      return {workspace,accounts:rows.slice(0,100),total,hasMore:rows.length>100,cursor:rows.slice(0,100).at(-1)?.accountId || params.after};
    },
    customer(accountId, chatId) {
      const account=canonicalJid(accountId),chat=canonicalJid(chatId);
      const row=db.prepare("SELECT value,deleted,updated_at,revision FROM customer_records WHERE workspace=? AND account=? AND record_key=?").get(workspace,account,"contact:"+chat);
      const hasProfile=!!row && !row.deleted;
      const profile=hasProfile?JSON.parse(row.value):{};
      // Tag identity comes from the stable record key, including older records without an id value.
      const tagRows=db.prepare("SELECT record_key,value FROM customer_records WHERE workspace=? AND account=? AND deleted=0 AND record_key LIKE 'tag:%'").all(workspace,account);
      const tagIds=Array.isArray(profile.tagIds)?profile.tagIds:[];
      const availableTags=tagRows.map(row=>({...JSON.parse(row.value),id:row.record_key.slice(4)})).filter(tag=>{
        const owner=tag.customerKey || (tag.customerJid?"wa:"+tag.customerJid:"");
        return owner?owner==="wa:"+chat:tagIds.includes(tag.id);
      }).sort((a,b)=>(Number(a.order) || 0)-(Number(b.order) || 0));
      const selectedTags=availableTags.filter(tag=>tagIds.includes(tag.id));
      const conversation=db.prepare("SELECT name,updated_at AS updatedAt FROM chat_conversations WHERE workspace=? AND account=? AND chat=?").get(workspace,account,chat);
      const backupMessageCount=db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE workspace=? AND account=? AND chat=?").get(workspace,account,chat).n;
      const hasBackup=!!conversation,profileName=typeof profile.name==="string"?profile.name.trim():"",backupName=conversation?.name || "";
      const association={workspace,accountId:account,chatId:chat,recordKey:"contact:"+chat,hasProfile,hasBackup,profileDeleted:!!row?.deleted,
        status:row?.deleted?(hasBackup?"profile-deleted":"missing"):(hasProfile?(hasBackup?"linked":"profile-only"):(hasBackup?"backup-only":"missing")),
        profileName,backupName,nameMismatch:!!profileName && !!backupName.trim() && profileName!==backupName.trim(),
        profileUpdatedAt:row?.updated_at || null,profileRevision:row?.revision || null,backupUpdatedAt:conversation?.updatedAt || null};
      const adminPrivate=privateRecord(db.prepare("SELECT * FROM admin_private_records WHERE workspace=? AND account=? AND chat=?").get(workspace,account,chat));
      return {accountId:account,chatId:chat,name:profileName || backupName || chat,updatedAt:conversation?.updatedAt || null,profile,adminPrivate,tags:selectedTags,availableTags,backupMessageCount,association};
    },
    customers(accountId, value = {}) {
      const account=canonicalJid(accountId),opts=options(value),kind=value.kind ?? "all";
      if(!["all","linked","profile-only","backup-only","profile-deleted","name-mismatch"].includes(kind))throw Object.assign(new Error("客户对应状态无效"),{statusCode:400});
      const params={...opts,account,kind};
      const where=`(@kind='all' OR c.associationStatus=@kind OR (@kind='name-mismatch' AND c.nameMismatch=1)) AND (@query='' OR
        EXISTS(SELECT 1 FROM admin_private_records n WHERE n.workspace=@workspace AND n.account=@account AND n.chat=c.chatId AND instr(lower(n.value),lower(@query))>0) OR
        instr(lower(c.name || ' ' || COALESCE(c.backupName,'') || ' ' || c.chatId),lower(@query))>0 OR
        (@phone<>'' AND instr(c.chatId,@phone)>0) OR
        instr(lower(COALESCE(json_extract(c.profileValue,'$.note'),'') || ' ' || COALESCE(json_extract(c.profileValue,'$.stage'),'') || ' ' ||
          COALESCE(json_extract(c.profileValue,'$.intent'),'') || ' ' || COALESCE(json_extract(c.profileValue,'$.source'),'')),lower(@query))>0 OR
        EXISTS(SELECT 1 FROM json_each(c.profileValue,'$.tagIds') ids JOIN customer_records t
          ON t.workspace=@workspace AND t.account=@account AND t.record_key='tag:' || ids.value AND t.deleted=0
          WHERE (COALESCE(json_extract(t.value,'$.customerKey'),'wa:' || json_extract(t.value,'$.customerJid'),'wa:' || c.chatId)='wa:' || c.chatId)
          AND instr(lower(json_extract(t.value,'$.name')),lower(@query))>0) OR
        EXISTS(SELECT 1 FROM chat_messages m WHERE m.workspace=@workspace AND m.account=@account AND m.chat=c.chatId AND ${messageSearch(opts.query)}))`;
      const rows=db.prepare(`${customerRows} SELECT c.*,
        (SELECT n.value FROM admin_private_records n WHERE n.workspace=@workspace AND n.account=@account AND n.chat=c.chatId) AS privateValue,
        (SELECT COUNT(*) FROM chat_messages m WHERE m.workspace=@workspace AND m.account=@account AND m.chat=c.chatId) AS messageCount,
        (SELECT m.value FROM chat_messages m WHERE m.workspace=@workspace AND m.account=@account AND m.chat=c.chatId ORDER BY m.rowid DESC LIMIT 1) AS previewValue
        FROM customers c WHERE ${where} AND c.chatId>@after ORDER BY c.chatId LIMIT 101`).all(params);
      const countParams={workspace,account,query:opts.query,phone:opts.phone,kind};
      const total=db.prepare(`${customerRows} SELECT COUNT(*) AS n FROM customers c WHERE ${where}`).get(countParams).n;
      const summary=db.prepare(`${customerRows} SELECT COUNT(*) AS total,
        COALESCE(SUM(associationStatus='linked'),0) AS linked,COALESCE(SUM(associationStatus='profile-only'),0) AS profileOnly,
        COALESCE(SUM(associationStatus='backup-only'),0) AS backupOnly,COALESCE(SUM(associationStatus='profile-deleted'),0) AS profileDeleted,COALESCE(SUM(nameMismatch),0) AS nameMismatch FROM customers`).get({workspace,account});
      const tagMap=new Map(db.prepare("SELECT record_key,value FROM customer_records WHERE workspace=? AND account=? AND deleted=0 AND record_key LIKE 'tag:%'").all(workspace,account).map(row=>[row.record_key.slice(4),{...JSON.parse(row.value),id:row.record_key.slice(4)}]));
      return {accountId:account,summary,total,hasMore:rows.length>100,cursor:rows.slice(0,100).at(-1)?.chatId || opts.after,
        customers:rows.slice(0,100).map(({profileValue,previewValue,privateValue,...row})=>{
          const message=previewValue?JSON.parse(previewValue):{};
          const profile=row.hasProfile && profileValue?JSON.parse(profileValue):{};
          const preview=[message.text,message.translationText,...(message.translations || []).map(t=>t.text),message.originalText].find(Boolean) || "";
          const tags=(Array.isArray(profile.tagIds)?profile.tagIds:[]).map(id=>tagMap.get(id)).filter(tag=>{
            if(!tag)return false;
            const owner=tag.customerKey || (tag.customerJid?"wa:"+tag.customerJid:"");
            return !owner || owner==="wa:"+row.chatId;
          }).sort((a,b)=>(Number(a.order) || 0)-(Number(b.order) || 0));
          return {...row,privateProfile:privateValue?JSON.parse(privateValue):{},note:typeof profile.note==="string"?profile.note:"",stage:profile.stage || "",intent:profile.intent || "",source:profile.source || "",important:!!profile.important,
            tags,latestUpdatedAt:Math.max(row.updatedAt || 0,row.profileUpdatedAt || 0) || null,
            hasProfile:!!row.hasProfile,hasBackup:!!row.hasBackup,nameMismatch:!!row.nameMismatch,preview:String(preview).slice(0,200)};
        })};
    },
    chats(accountId, value = {}) {return {accountId:canonicalJid(accountId),...store.chats(accountId,value.after,value)};},
    messages(accountId, chatId, value = {}) {
      const account=canonicalJid(accountId),chat=canonicalJid(chatId),page=store.messages(account,chat,value.after,value);
      const count=db.prepare("SELECT COUNT(*) AS n FROM chat_message_versions WHERE workspace=? AND account=? AND chat=? AND message_id=?");
      return {accountId:account,...page,messages:page.messages.map(m=>({...m,historyCount:count.get(workspace,account,chat,m.id).n})),customer:this.customer(account,chat)};
    },
    messageHistory(accountId, chatId, value = {}) {
      const account=canonicalJid(accountId),chat=canonicalJid(chatId),{messageId,after=0}=value;
      if(typeof messageId!=="string" || !messageId || messageId.length>500 || /[\r\n\0]/.test(messageId))throw Object.assign(new Error("消息 ID 无效"),{statusCode:400});
      if(!Number.isSafeInteger(after) || after<0)throw Object.assign(new Error("历史版本游标无效"),{statusCode:400});
      const rows=db.prepare(`SELECT version_id AS versionId,value,captured_at AS capturedAt,archived_at AS archivedAt FROM chat_message_versions
        WHERE workspace=? AND account=? AND chat=? AND message_id=? AND version_id<? ORDER BY version_id DESC LIMIT 101`).all(workspace,account,chat,messageId,after || Number.MAX_SAFE_INTEGER);
      const total=db.prepare("SELECT COUNT(*) AS n FROM chat_message_versions WHERE workspace=? AND account=? AND chat=? AND message_id=?").get(workspace,account,chat,messageId).n;
      return {accountId:account,chatId:chat,messageId,total,hasMore:rows.length>100,cursor:rows.slice(0,100).at(-1)?.versionId || after,
        versions:rows.slice(0,100).map(({value,...row})=>({...row,message:JSON.parse(value)}))};
    },
  };
}
