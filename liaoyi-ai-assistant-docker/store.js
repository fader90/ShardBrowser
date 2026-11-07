import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
// Permanent account-scoped data; deliberately independent of cache_entries/TTL.
const JID = /^[0-9]+(?:-[0-9]+)?@(c\.us|s\.whatsapp\.net|lid|g\.us)$/;
export function canonicalJid(value) {
  const jid = String(value || "").replace(/:\d+(?=@)/, "").replace(/@s\.whatsapp\.net$/, "@c.us");
  if (!JID.test(jid)) throw Object.assign(new Error("无效的 WhatsApp JID"), { statusCode: 400 });
  return jid;
}
const fail = (message) => { throw Object.assign(new Error(message), { statusCode: 400 }); };
function normalizedPhone(value) {
  const text=String(value || "").trim();
  if(text && !/^\+?[\d\s().-]+$/.test(text))return "";
  const digits=text.replace(/\D/g,"");
  return digits.length>=7 && digits.length<=15 ? digits : "";
}
function searchOptions(options = {}) {
  const {query = "", direction = "all", latest = false} = options;
  if (typeof query !== "string" || query.length > 300) fail("搜索关键词最多300字");
  if (!["all", "incoming", "outgoing"].includes(direction)) fail("搜索方向无效");
  if (typeof latest !== "boolean") fail("最新消息选项无效");
  return {query:query.trim(), direction, latest};
}
// Literal substring matching: %, _ and SQL-looking input are never treated as patterns/code.
const messageBody = alias => `COALESCE(json_extract(${alias}.value,'$.text'),'') || char(10) ||
  COALESCE(json_extract(${alias}.value,'$.originalText'),'') || char(10) || COALESCE(json_extract(${alias}.value,'$.translationText'),'') || char(10) ||
  COALESCE((SELECT group_concat(json_extract(tr.value,'$.text'),char(10)) FROM json_each(${alias}.value,'$.translations') tr),'') || char(10) || COALESCE(json_extract(${alias}.value,'$.contextNote'),'') || char(10) ||
  COALESCE(json_extract(${alias}.value,'$.replySuggestion'),'') || char(10) || COALESCE(json_extract(${alias}.value,'$.quote'),'')`;
export const MESSAGE_SEARCH = `instr(lower(${messageBody('m')}),lower(@query))>0`;
export function messageSearch(query = '') {
  return [...query].length >= 3
    ? `(m.rowid IN (SELECT rowid FROM chat_message_search_v1 WHERE chat_message_search_v1 MATCH ('"' || replace(@query,'"','""') || '"')) AND ${MESSAGE_SEARCH})`
    : MESSAGE_SEARCH;
}
function migrateMessageSearch(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS message_page_v1 ON chat_messages(workspace,account,chat);
    CREATE INDEX IF NOT EXISTS message_direction_page_v1 ON chat_messages(workspace,account,chat,json_extract(value,'$.direction'));`);
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='chat_message_search_v1'").get())return;
  db.transaction(()=>{
    db.exec(`CREATE VIRTUAL TABLE chat_message_search_v1 USING fts5(body,tokenize='trigram');
      INSERT INTO chat_message_search_v1(rowid,body) SELECT m.rowid,${messageBody('m')} FROM chat_messages m;
      CREATE TRIGGER chat_search_insert AFTER INSERT ON chat_messages BEGIN
        INSERT INTO chat_message_search_v1(rowid,body) VALUES(new.rowid,${messageBody('new')}); END;
      CREATE TRIGGER chat_search_update AFTER UPDATE OF value ON chat_messages WHEN old.value<>new.value BEGIN
        DELETE FROM chat_message_search_v1 WHERE rowid=old.rowid;
        INSERT INTO chat_message_search_v1(rowid,body) VALUES(new.rowid,${messageBody('new')}); END;
      CREATE TRIGGER chat_search_delete AFTER DELETE ON chat_messages BEGIN
        DELETE FROM chat_message_search_v1 WHERE rowid=old.rowid; END;`);
  })();
}
function messagePreview(raw,query) {
  if(!raw)return "";
  const message=JSON.parse(raw), fields=[["正文",message.text],["原文",message.originalText],["译文",message.translationText],...(message.translations || []).map(item=>["译文",item.text]),["语境",message.contextNote],["建议",message.replySuggestion],["引用",message.quote]];
  const found=fields.find(([,value])=>value && query && value.toLocaleLowerCase().includes(query.toLocaleLowerCase())) || fields.find(([,value])=>value);
  if(!found)return "";
  const [label,value]=found, index=query?value.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()):0, start=Math.max(0,index-35);
  return `${label}：${start?"…":""}${value.slice(start,start+160)}${value.length>start+160?"…":""}`;
}
export const SECTIONS = new Set(["customer", "translation", "translationService", "ai", "session", "backup"]);
export function assertPublic(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("资料必须为对象");
  function walk(item) {
    if (!item || typeof item !== "object") return;
    for (const [key, child] of Object.entries(item)) {
      if (/^(?:__proto__|constructor|prototype)$/.test(key) || /(?:api.?key|token|password|secret|authorization)$/i.test(key)) fail("资料不能包含密钥或特殊对象属性");
      walk(child);
    }
  }
  walk(value);
  if (JSON.stringify(value).length > 128 * 1024) fail("单条资料超过限制");
  return value;
}

export function createStore(db, workspace = "default") {
  db.exec(`CREATE TABLE IF NOT EXISTS admin_private_records (
    workspace TEXT NOT NULL, account TEXT NOT NULL, chat TEXT NOT NULL,
    value TEXT NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(workspace,account,chat));`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_records (
    workspace TEXT NOT NULL, account TEXT NOT NULL, record_key TEXT NOT NULL,
    revision INTEGER NOT NULL, value TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL, PRIMARY KEY(workspace, account, record_key));
    CREATE TABLE IF NOT EXISTS customer_sequences (
    workspace TEXT NOT NULL, account TEXT NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(workspace, account));
    CREATE INDEX IF NOT EXISTS customer_revision ON customer_records(workspace,account,revision);`);
  const select = db.prepare("SELECT * FROM customer_records WHERE workspace=? AND account=? AND record_key=?");
  const decode = (row) => row ? { key: row.record_key, revision: row.revision, value: JSON.parse(row.value), deleted: Boolean(row.deleted), updatedAt: row.updated_at } : null;
  function key(value) {
    if (typeof value !== "string" || value.length > 250) fail("无效资料键");
    const colon = value.indexOf(":"), kind = value.slice(0, colon), id = value.slice(colon + 1);
    if (kind === "contact") return `contact:${canonicalJid(id)}`;
    if (kind === "tag" && /^[a-zA-Z0-9._-]{1,100}$/.test(id)) return value;
    if (kind === "settings" && SECTIONS.has(id)) return value;
    fail("不支持的资料类型");
  }
  const upsert = db.prepare(`INSERT INTO customer_records VALUES(?,?,?,?,?,?,?) ON CONFLICT(workspace,account,record_key)
    DO UPDATE SET revision=excluded.revision,value=excluded.value,deleted=excluded.deleted,updated_at=excluded.updated_at`);
  const next = db.prepare(`INSERT INTO customer_sequences VALUES(?,?,1) ON CONFLICT(workspace,account)
    DO UPDATE SET revision=revision+1 RETURNING revision`);
  const write = db.transaction((account, changes) => changes.map((change) => {
    const recordKey = key(change.key);
    if (!Number.isSafeInteger(change.baseRevision) || change.baseRevision < 0) fail("缺少 baseRevision");
    const value = assertPublic(change.value || {});
    const current = decode(select.get(workspace, account, recordKey));
    if ((current?.revision || 0) !== change.baseRevision) return { key: recordKey, conflict: true, current };
    if(recordKey.startsWith("contact:") && !change.deleted){
      const jidPhone=recordKey.match(/^contact:(\d+)@c\.us$/)?.[1];
      if(jidPhone && Object.hasOwn(value,"phone"))value.phone=jidPhone;
      else if(Object.hasOwn(value,"phone")){
        const phone=normalizedPhone(value.phone);
        if(String(value.phone || "").trim() && !phone)fail("客户手机号格式无效");
        value.phone=phone;
      }else if(!current?.deleted && current?.value?.phone)value.phone=current.value.phone;
    }
    if(recordKey.startsWith("tag:") && !change.deleted){
      const owner=value.customerKey || (value.customerJid?"wa:"+value.customerJid:"");
      if(owner && (!owner.startsWith("wa:") || owner!=="wa:"+canonicalJid(owner.slice(3))))fail("标签必须绑定有效客户 JID");
      const previousOwner=current?.value?.customerKey || (current?.value?.customerJid?"wa:"+current.value.customerJid:"");
      if(previousOwner && owner!==previousOwner)fail("标签不能移到其他客户，请为对应客户新建标签");
    }
    const revision = next.get(workspace, account).revision;
    upsert.run(workspace, account, recordKey, revision, JSON.stringify(value), change.deleted ? 1 : 0, Date.now());
    return { key: recordKey, record: decode(select.get(workspace, account, recordKey)) };
  }));
  db.exec(`CREATE TABLE IF NOT EXISTS chat_messages (
    workspace TEXT NOT NULL, account TEXT NOT NULL, chat TEXT NOT NULL, message_id TEXT NOT NULL,
    value TEXT NOT NULL, captured_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(workspace,account,chat,message_id));
    CREATE TABLE IF NOT EXISTS chat_conversations (
    workspace TEXT NOT NULL, account TEXT NOT NULL, chat TEXT NOT NULL, name TEXT NOT NULL,
    updated_at INTEGER NOT NULL, PRIMARY KEY(workspace,account,chat));`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_message_versions (
    version_id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, account TEXT NOT NULL, chat TEXT NOT NULL,
    message_id TEXT NOT NULL, content_hash TEXT NOT NULL, value TEXT NOT NULL,
    captured_at INTEGER NOT NULL, archived_at INTEGER NOT NULL,
    UNIQUE(workspace,account,chat,message_id,content_hash));
    CREATE INDEX IF NOT EXISTS chat_version_page ON chat_message_versions(workspace,account,chat,message_id,version_id);`);
  migrateMessageSearch(db);
  const messageGet = db.prepare("SELECT rowid,* FROM chat_messages WHERE workspace=? AND account=? AND chat=? AND message_id=?");
  const messagePut = db.prepare(`INSERT INTO chat_messages VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(workspace,account,chat,message_id) DO UPDATE SET value=excluded.value,captured_at=excluded.captured_at,updated_at=excluded.updated_at`);
  const messageTouch = db.prepare("UPDATE chat_messages SET captured_at=? WHERE workspace=? AND account=? AND chat=? AND message_id=?");
  const archiveMessage = db.prepare(`INSERT OR IGNORE INTO chat_message_versions
    (workspace,account,chat,message_id,content_hash,value,captured_at,archived_at) VALUES(?,?,?,?,?,?,?,?)`);
  const backupWrite = db.transaction((account, chat, name, messages, capturedAt) => {
    let written = 0;
    for (const input of messages) {
      assertPublic(input);
      if (typeof input.id !== "string" || !input.id || input.id.length > 500 || /[\r\n\0]/.test(input.id)) fail("缺少稳定消息 ID");
      if (!["incoming","outgoing","unknown"].includes(input.direction)) fail("消息方向无效");
      // Only persist the exporter contract, never arbitrary page objects or credentials.
      const value = {id:input.id,direction:input.direction};
      for (const key of ["sender","time","operator","status","text","quote","originalText","translationText","contextNote","replySuggestion"]) {
        if (input[key] !== undefined) {
          if (typeof input[key] !== "string" || input[key].length > 100000) fail("消息字段无效："+key);
          value[key] = input[key];
        }
      }
      value.isRevoked = input.isRevoked === true;
      for (const key of ["attachments","translations"]) if (input[key] !== undefined) {
        if (!Array.isArray(input[key]) || input[key].length > 100 || input[key].some(v=>!v || typeof v!=="object" || Object.values(v).some(s=>typeof s!=="string"))) fail("消息数组无效");
        value[key] = input[key];
      }
      const previous = messageGet.get(workspace,account,chat,input.id);
      if (previous && previous.captured_at > capturedAt) continue;
      const old = previous ? JSON.parse(previous.value) : {};
      if (old.isRevoked && !value.isRevoked) continue;
      // This is an archive, not a mirror: sparse DOM snapshots and revocations
      // must not erase previously captured content. Real edits retain a prior version.
      const edited=typeof value.text==="string" && value.text.trim()!=="" && value.text!==old.text && !value.isRevoked;
      if ((!value.text?.trim() || value.isRevoked) && old.text?.trim()) value.text=old.text;
      if(value.direction==="unknown" && old.direction)value.direction=old.direction;
      for(const key of ["sender","time","operator","quote"])if(!value[key]?.trim() && old[key]?.length)value[key]=old[key];
      if(!value.status?.trim() && old.status?.length)value.status=old.status;
      if(!edited || value.isRevoked)for(const key of ["originalText","translationText","contextNote","replySuggestion","translations","attachments"]) {
        if(!value[key]?.length && old[key]?.length)value[key]=old[key];
      }
      // An empty field newly introduced by a sparse redraw carries no new data.
      // Do not manufacture a historical revision for absent-versus-empty values.
      if(previous)for(const key of ["sender","time","operator","status","quote",...(!edited?["text","originalText","translationText","contextNote","replySuggestion","translations","attachments"]:[])]) {
        if(old[key]===undefined && (Array.isArray(value[key])?value[key].length===0:typeof value[key]==="string" && !value[key].trim()))delete value[key];
      }
      if (isDeepStrictEqual(old,value)) {
        messageTouch.run(capturedAt,workspace,account,chat,input.id);
        continue;
      }
      if(previous)archiveMessage.run(workspace,account,chat,input.id,createHash("sha256").update(previous.value).digest("hex"),previous.value,previous.captured_at,Date.now());
      messagePut.run(workspace,account,chat,input.id,JSON.stringify(value),capturedAt,Date.now());
      written++;
    }
    db.prepare(`INSERT INTO chat_conversations VALUES(?,?,?,?,?) ON CONFLICT(workspace,account,chat)
      DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at`).run(workspace,account,chat,name,Date.now());
    return {written};
  });
  return {
    backup(accountId, chatId, name, messages, capturedAt) {
      if (!Array.isArray(messages) || !messages.length || messages.length > 100) fail("每批备份1至100条消息");
      if (!Number.isSafeInteger(capturedAt) || capturedAt < 1 || capturedAt > Date.now()+300000) fail("采集时间无效");
      return backupWrite(canonicalJid(accountId),canonicalJid(chatId),String(name || chatId).slice(0,500),messages,capturedAt);
    },
    chats(accountId, after = "", options = {}) {
      const account = canonicalJid(accountId);
      if (typeof after!=="string" || after.length>250) fail("会话游标无效");
      const {query} = searchOptions(options);
      const phoneQuery=/^\+?[\d\s().-]+$/.test(query) && query.replace(/\D/g,"").length>=5 ? query.replace(/\D/g,"") : "";
      const where = `c.workspace=@workspace AND c.account=@account AND (@query='' OR
        instr(lower(c.name || ' ' || c.chat),lower(@query))>0 OR
        (@phoneQuery<>'' AND instr(c.chat,@phoneQuery)>0) OR
        EXISTS(SELECT 1 FROM customer_records p WHERE p.workspace=c.workspace AND p.account=c.account
          AND p.record_key='contact:' || c.chat AND p.deleted=0 AND instr(lower(
            COALESCE(json_extract(p.value,'$.name'),'') || ' ' || COALESCE(json_extract(p.value,'$.note'),'') || ' ' ||
            COALESCE(json_extract(p.value,'$.source'),'') || ' ' || COALESCE(json_extract(p.value,'$.stage'),'') || ' ' || COALESCE(json_extract(p.value,'$.intent'),'')),lower(@query))>0) OR
        EXISTS(SELECT 1 FROM customer_records p, json_each(p.value,'$.tagIds') ids
          JOIN customer_records t ON t.workspace=p.workspace AND t.account=p.account AND t.record_key='tag:' || ids.value AND t.deleted=0
          WHERE p.workspace=c.workspace AND p.account=c.account AND p.record_key='contact:' || c.chat AND p.deleted=0
          AND COALESCE(json_extract(t.value,'$.customerKey'),'wa:' || json_extract(t.value,'$.customerJid'),'wa:' || c.chat)='wa:' || c.chat
          AND instr(lower(json_extract(t.value,'$.name')),lower(@query))>0) OR
        EXISTS(SELECT 1 FROM chat_messages m WHERE m.workspace=c.workspace AND m.account=c.account AND m.chat=c.chat AND ${messageSearch(query)}))`;
      const params={workspace,account,query,phoneQuery};
      const rows = db.prepare(`SELECT c.chat AS chatId,c.name,c.updated_at AS updatedAt,
        (SELECT COUNT(*) FROM chat_messages m WHERE m.workspace=c.workspace AND m.account=c.account AND m.chat=c.chat) AS messageCount,
        (SELECT m.value FROM chat_messages m
          WHERE m.workspace=c.workspace AND m.account=c.account AND m.chat=c.chat AND (@query='' OR ${messageSearch(query)}) ORDER BY m.rowid DESC LIMIT 1) AS previewValue
        FROM chat_conversations c WHERE ${where} AND c.chat>@after ORDER BY c.chat LIMIT 101`).all({...params,after});
      const total=db.prepare(`SELECT COUNT(*) AS n FROM chat_conversations c WHERE ${where}`).get(params).n;
      return {chats:rows.slice(0,100).map(({previewValue,...row})=>({...row,preview:messagePreview(previewValue,query)})),total,hasMore:rows.length>100,cursor:rows.slice(0,100).at(-1)?.chatId || after};
    },
    messages(accountId, chatId, after = 0, options = {}) {
      const account=canonicalJid(accountId), chat=canonicalJid(chatId);
      if (!Number.isSafeInteger(after) || after<0) fail("消息游标无效");
      const {query,direction,latest}=searchOptions(options), params={workspace,account,chat,query,direction};
      const where=`m.workspace=@workspace AND m.account=@account AND m.chat=@chat AND (@query='' OR ${messageSearch(query)})
        ${direction==='all'?'':"AND json_extract(m.value,'$.direction')=@direction"}`;
      const rows=latest
        ? db.prepare(`SELECT m.rowid,m.value FROM chat_messages m WHERE ${where} AND m.rowid<@after ORDER BY m.rowid DESC LIMIT 101`).all({...params,after:after || Number.MAX_SAFE_INTEGER})
        : db.prepare(`SELECT m.rowid,m.value FROM chat_messages m WHERE ${where} AND m.rowid>@after ORDER BY m.rowid LIMIT 101`).all({...params,after});
      const total=db.prepare(`SELECT COUNT(*) AS n FROM chat_messages m WHERE ${where}`).get(params).n;
      const page=rows.slice(0,100),cursor=page.at(-1)?.rowid || after;
      return {chatId,total,messages:(latest?[...page].reverse():page).map(r=>JSON.parse(r.value)),cursor,hasMore:rows.length>100};
    },
    lookupChats(query = "", limit = 20) {
      if (typeof query !== "string" || query.trim().length < 3 || query.length > 180) fail("历史会话匹配关键词无效");
      const raw = query.trim();
      const exactJid = /^\d+(?:-\d+)?@(c\.us|s\.whatsapp\.net|lid|g\.us)$/.test(raw)
        ? canonicalJid(raw)
        : "";
      const formattedPhone = /^\+?[\d\s().-]+$/.test(raw) ? raw.replace(/\D/g, "") : "";
      const phone = formattedPhone.length >= 3 && formattedPhone.length <= 15
        ? formattedPhone
        : exactJid.match(/^(\d+)@c\.us$/)?.[1] || "";
      const phoneCUs = phone ? `${phone}@c.us` : "";
      const phoneSWhatsapp = phone ? `${phone}@s.whatsapp.net` : "";
      const max = Number.isSafeInteger(limit) ? Math.max(1, Math.min(50, limit)) : 20;
      const rows = db.prepare(`
        SELECT c.account,c.chat,c.name,c.updated_at,
          (SELECT json_extract(p.value,'$.phone') FROM customer_records p
            WHERE p.workspace=c.workspace AND p.account=c.account
              AND p.record_key='contact:' || c.chat AND p.deleted=0 LIMIT 1) AS profile_phone,
          (SELECT COUNT(*) FROM chat_messages m
            WHERE m.workspace=c.workspace AND m.account=c.account AND m.chat=c.chat) AS message_count
        FROM chat_conversations c
        WHERE c.workspace=@workspace AND EXISTS (
          SELECT 1 FROM chat_messages present
            WHERE present.workspace=c.workspace AND present.account=c.account AND present.chat=c.chat
        ) AND (
          (@exactJid<>'' AND c.chat=@exactJid) OR
          (@phone<>'' AND c.chat IN (@phoneCUs,@phoneSWhatsapp)) OR
          (@phone<>'' AND c.chat LIKE '%@lid' AND EXISTS(SELECT 1 FROM customer_records p
            WHERE p.workspace=c.workspace AND p.account=c.account
              AND p.record_key='contact:' || c.chat AND p.deleted=0
              AND replace(replace(replace(replace(replace(replace(COALESCE(json_extract(p.value,'$.phone'),''),'+',''),' ',''),'-',''),'(',''),')',''),'.','')=@phone)) OR
          (@phone='' AND @exactJid='' AND @text<>'' AND (instr(lower(c.name),lower(@text))>0 OR EXISTS(
            SELECT 1 FROM customer_records p WHERE p.workspace=c.workspace AND p.account=c.account
              AND p.record_key='contact:' || c.chat AND p.deleted=0
              AND instr(lower(COALESCE(json_extract(p.value,'$.name'),'') || ' ' || COALESCE(json_extract(p.value,'$.note'),'')),lower(@text))>0
          )))
        )
        ORDER BY CASE WHEN (@exactJid<>'' AND c.chat=@exactJid) OR (@phone<>'' AND c.chat IN (@phoneCUs,@phoneSWhatsapp)) THEN 0 ELSE 1 END,
          c.updated_at DESC LIMIT @limit`).all({workspace,exactJid,phone,phoneCUs,phoneSWhatsapp,text:raw,limit:max});
      return {matches:rows.map(row=>({
        accountId:row.account,
        chatId:row.chat,
        phone:row.chat.match(/^(\d+)@c\.us$/)?.[1] || row.chat.match(/^(\d+)@s\.whatsapp\.net$/)?.[1] || (row.chat.endsWith("@lid") ? normalizedPhone(row.profile_phone) : ""),
        name:row.name,
        messageCount:row.message_count,
        updatedAt:row.updated_at,
      }))};
    },
    pull(accountId, since = 0) {
      const account = canonicalJid(accountId);
      if (!Number.isSafeInteger(since) || since < 0) fail("游标无效");
      const rows = db.prepare("SELECT * FROM customer_records WHERE workspace=? AND account=? AND revision>? ORDER BY revision LIMIT 501").all(workspace, account, since);
      const records = rows.slice(0, 500).map(decode);
      return { records, cursor: records.at(-1)?.revision ?? since, hasMore: rows.length > 500 };
    },
    push(account, changes) {
      if (!Array.isArray(changes) || changes.length > 100) fail("每批最多100条资料");
      return { results: write(canonicalJid(account), changes) };
    },
    settings(account) {
      const result = {};
      if (!account) return result;
      for (const section of SECTIONS) {
        const row = decode(select.get(workspace, canonicalJid(account), `settings:${section}`));
        if (row && !row.deleted) result[section] = row.value;
      }
      return result;
    },
  };
}
