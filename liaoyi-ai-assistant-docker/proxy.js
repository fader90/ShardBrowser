import { socksDispatcher } from "fetch-socks";
import { fetch as socksFetch } from "undici";

const DEFAULT_SOCKS5_PORT = 1080;
const dispatcherCache = new Map();

function decode(value, label) {
  try { return decodeURIComponent(value); }
  catch { throw new Error(`SOCKS5_PROXY ${label} 编码无效`); }
}

export function parseSocks5Proxy(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const source = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `socks5://${raw}`;
  let url;
  try { url = new URL(source); }
  catch { throw new Error("SOCKS5_PROXY 必须是 socks5://host:port 地址"); }
  if (!["socks5:", "socks5h:", "socks:"].includes(url.protocol)) throw new Error("SOCKS5_PROXY 只支持 socks5:// 地址");
  if (!url.hostname || (url.pathname && url.pathname !== "/") || url.search || url.hash) throw new Error("SOCKS5_PROXY 不得包含路径、查询参数或片段");
  const port = Number(url.port || DEFAULT_SOCKS5_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SOCKS5_PROXY 端口必须是1–65535的整数");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const userId = decode(url.username, "用户名");
  const password = decode(url.password, "密码");
  if (Boolean(userId) !== Boolean(password)) throw new Error("SOCKS5_PROXY 用户名和密码必须同时填写");
  return {type: 5, host, port, ...(userId ? {userId, password} : {})};
}

export function socks5ProxyStatus(value) {
  const raw = String(value || "").trim();
  if (!raw) return {configured: false, valid: true};
  try { parseSocks5Proxy(raw); return {configured: true, valid: true}; }
  catch (error) { return {configured: true, valid: false, error: error.message}; }
}

function dispatcherFor(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (dispatcherCache.has(raw)) return dispatcherCache.get(raw);
  const dispatcher = socksDispatcher(parseSocks5Proxy(raw), {connect: {timeout: 20_000}});
  dispatcherCache.set(raw, dispatcher);
  return dispatcher;
}

export function fetchWithSocks5(url, options = {}, proxyValue = "") {
  const dispatcher = dispatcherFor(proxyValue);
  // 代理 dispatcher 与 fetch 使用同一套 Undici，避免 Node 内置版本的回调接口差异。
  return dispatcher ? socksFetch(url,{...options,dispatcher}) : fetch(url,options);
}
