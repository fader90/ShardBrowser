export type ImportCookie = { domain: string; name: string; value: string; path: string; expires?: number; secure: boolean; http_only: boolean; same_site?: string };
/** Chrome exports, extension exports, Netscape files, or a Cookie header with a chosen website. */
export function parseCookieInput(text: string, website?: string, now = Date.now() / 1000): ImportCookie[] {
  if (text.length > 5 * 1024 * 1024) throw new Error("Cookie 内容不能超过 5 MB");
  const input = text.replace(/^\uFEFF/, "").trim();
  if (!input) throw new Error("请输入 Cookie 内容");
  let rows: any[];
  if (input.startsWith("[") || input.startsWith("{")) {
    let data: any; try { data = JSON.parse(input); } catch { throw new Error("Cookie JSON 格式错误"); }
    rows = Array.isArray(data) ? data : data.cookies;
    if (!Array.isArray(rows)) throw new Error("Cookie 应为 JSON 数组或包含 cookies 数组的对象");
  } else if (input.includes("\t")) {
    rows = input.split(/\r?\n/).filter(line => line && (!line.startsWith("#") || line.startsWith("#HttpOnly_"))).map(line => {
      const [domain, , path, secure, expires, name, ...values] = line.split("\t");
      if (values.length === 0) throw new Error("Netscape Cookie 缺少字段");
      return { domain: domain.replace(/^#HttpOnly_/, ""), path, secure: secure === "TRUE", expires: Number(expires) || undefined, httpOnly: domain.startsWith("#HttpOnly_"), name, value: values.join("\t") };
    });
  } else {
    let target: URL; try { target = new URL(website || ""); } catch { throw new Error("Cookie 请求头格式需要先选择账号网站"); }
    if (!["https:", "http:"].includes(target.protocol)) throw new Error("Cookie 网站地址无效");
    rows = input.replace(/^cookie:\s*/i, "").split(";").filter(value => value.trim()).map(part => {
      const index = part.indexOf("="); if (index < 1) throw new Error("Cookie 请求头格式错误");
      return { domain: target.hostname, name: part.slice(0, index).trim(), value: part.slice(index + 1).trim(), secure: target.protocol === "https:" };
    });
  }
  if (!rows.length || rows.length > 10000) throw new Error("Cookie 数量必须在 1 至 10000 之间");
  const keys = new Set<string>();
  return rows.map((row, index) => {
    const fail = (reason: string): never => { throw new Error(`Cookie 第 ${index + 1} 项：${reason}`); };
    if (!row || typeof row !== "object" || typeof row.name !== "string" || typeof row.value !== "string") return fail("名称和值必须是文本");
    const domain = typeof row.domain === "string" ? row.domain.trim().toLowerCase() : "";
    if (!domain || !/^\.?[a-z\d.-]+$/i.test(domain) || domain === "." || domain.includes("..")) return fail("域名无效");
    if (!row.name || /[\x00-\x20\x7f;=]/.test(row.name) || /[\r\n\x00]/.test(row.value)) return fail("名称或值含无效字符");
    const path = row.path ?? "/"; if (typeof path !== "string" || !path.startsWith("/") || /[\r\n\x00]/.test(path)) return fail("路径无效");
    const expiration = row.expires ?? row.expirationDate;
    let expires: number | undefined;
    if (row.session !== true && expiration != null && expiration !== -1 && expiration !== 0) {
      if (typeof expiration !== "number" || !Number.isFinite(expiration)) return fail("过期时间必须为 Unix 秒数");
      if (expiration <= now) return fail("已过期，请重新导出有效 Cookie");
      if (expiration > 253402300799) return fail("过期时间应使用秒而非毫秒");
      expires = expiration;
    }
    const secure = row.secure === true, http_only = row.http_only === true || row.httpOnly === true;
    const rawSameSite = row.same_site ?? row.sameSite;
    const same_site = rawSameSite == null ? undefined : ({ strict: "Strict", lax: "Lax", none: "None", no_restriction: "None", unspecified: "unspecified" } as Record<string, string>)[String(rawSameSite).toLowerCase()];
    if (rawSameSite != null && !same_site) return fail("SameSite 值无效");
    if (same_site === "None" && !secure) return fail("SameSite=None 需要 Secure");
    if (row.name.startsWith("__Secure-") && !secure) return fail("__Secure- Cookie 需要 Secure");
    if (row.name.startsWith("__Host-") && (!secure || domain.startsWith(".") || path !== "/")) return fail("__Host- Cookie 域名、路径或 Secure 无效");
    const key = `${domain}\n${path}\n${row.name}`; if (keys.has(key)) return fail("存在重复的域名、路径和名称"); keys.add(key);
    return { domain, name: row.name, value: row.value, path, expires, secure, http_only, same_site };
  });
}
