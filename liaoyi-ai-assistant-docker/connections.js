import { canonicalJid } from "./store.js";

export function createConnectionReports(db, workspace) {
  db.exec(`CREATE TABLE IF NOT EXISTS connection_reports_v1 (
    workspace TEXT NOT NULL, account TEXT NOT NULL, client TEXT NOT NULL,
    value TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(workspace,account,client));`);
  const put = db.prepare(`INSERT INTO connection_reports_v1 VALUES(?,?,?,?,?) ON CONFLICT(workspace,account,client) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`);
  return {
    save(body) {
      const fail = (field) => {throw Object.assign(new Error("连接状态报告格式无效"+(field?"："+field:"")),{statusCode:400});};
      if(!body || typeof body!=="object" || Array.isArray(body))fail("body");
      const accountId = canonicalJid(body.accountId);
      if(typeof body.clientId!=="string" || !/^[a-zA-Z0-9-]{1,80}$/.test(body.clientId))fail("clientId");
      if(typeof body.extensionVersion!=="string" || !/^\d+(?:\.\d+){2,3}$/.test(body.extensionVersion) || /\s/.test(body.extensionVersion))fail("extensionVersion");
      if (!Array.isArray(body.connections) || body.connections.length !== 3 || new Set(body.connections.map(value=>value?.key)).size !== 3) fail("connections");
      const connections = body.connections.map(value => {
        if (!value || typeof value!=="object" || !["translation","ai","sync"].includes(value.key) || !["docker","direct"].includes(value.mode) || !["ok","error","disabled","direct","unconfigured"].includes(value.status)) fail("connections.route");
        let url="",location="direct";
        if (value.mode === "docker" && value.url) {
          let parsed;try {parsed = new URL(value.url);} catch {fail();}
          if (!["http:","https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || !["", "/"].includes(parsed.pathname)) fail();
          url=parsed.origin;
          location=/^(localhost|127\.0\.0\.1|\[::1\])$/.test(parsed.hostname) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(parsed.hostname) ? "local" : "remote";
        }
        return {key:value.key,mode:value.mode,url,location,status:value.status,checkedAt:Number.isSafeInteger(value.checkedAt)?value.checkedAt:0,latencyMs:Number.isFinite(value.latencyMs)?Math.max(0,Math.min(60000,value.latencyMs)):null,error:["auth","http","network"].includes(value.error)?value.error:""};
      });
      const value={accountId,clientId:body.clientId,extensionVersion:body.extensionVersion,connections,backup:{enabled:body.backup?.enabled !== false,autoBackup:body.backup?.autoBackup !== false}};
      put.run(workspace,accountId,body.clientId,JSON.stringify(value),Date.now());
      return {received:true};
    },
    list(accountId) {
      const rows=accountId ? db.prepare("SELECT * FROM connection_reports_v1 WHERE workspace=? AND account=? ORDER BY updated_at DESC LIMIT 100").all(workspace,canonicalJid(accountId)) : db.prepare("SELECT * FROM connection_reports_v1 WHERE workspace=? ORDER BY updated_at DESC LIMIT 100").all(workspace);
      return {reports:rows.map(row=>({...JSON.parse(row.value),lastSeen:row.updated_at,stale:Date.now()-row.updated_at>90000}))};
    },
  };
}
