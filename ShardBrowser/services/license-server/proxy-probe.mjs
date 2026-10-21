import { spawn } from 'node:child_process';
import { createServer, createConnection, isIP } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest, Agent } from 'node:https';
import { connect as tlsConnect } from 'node:tls';
import { setTimeout as pause } from 'node:timers/promises';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Keep this translation aligned with the desktop proxy_engine.rs implementation.
export function probeOutbound(proxy) {
  const url = new URL(proxy.endpoint), protocol = url.protocol;
  const server = url.hostname.replace(/^\[|\]$/g, '');
  const outbound = { tag: 'probe', server, server_port: Number(url.port || (protocol === 'http:' ? 80 : 443)) };
  if (['socks5:', 'socks5h:'].includes(protocol)) Object.assign(outbound, { type: 'socks', version: '5', username: proxy.username, password: proxy.password });
  else if (['http:', 'https:'].includes(protocol)) Object.assign(outbound, { type: 'http', username: proxy.username, password: proxy.password });
  else if (protocol === 'hysteria2:') Object.assign(outbound, { type: 'hysteria2', password: proxy.password || proxy.username });
  else throw new Error('invalid_protocol');
  if (['https:', 'hysteria2:'].includes(protocol)) {
    outbound.tls = { enabled: true, server_name: url.searchParams.get('sni') || server, insecure: ['1', 'true'].includes(url.searchParams.get('insecure')) };
  }
  if (protocol === 'hysteria2:' && url.searchParams.has('obfs')) outbound.obfs = { type: 'salamander', password: proxy.obfs_password };
  return outbound;
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function waitForEngine(port, signal, exited) {
  for (;;) {
    signal.throwIfAborted();
    if (exited()) throw new Error('engine_failed');
    const ready = await new Promise(resolve => {
      const socket = createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => { socket.destroy(); resolve(false); });
    });
    if (ready) return;
    await pause(25, undefined, { signal });
  }
}

// One HTTPS request through the local engine. There is no direct fallback and
// the destination is chosen by the service, never by the administrative request.
function requestThroughEngine(port, target, signal, targetCa) {
  return new Promise((resolve, reject) => {
    let socket, secure, request, agent, settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true; signal.removeEventListener('abort', abort);
      request?.destroy(); secure?.destroy(); socket?.destroy(); tunnel.destroy(); agent?.destroy();
      error ? reject(error) : resolve(value);
    };
    const abort = () => finish(signal.reason);
    const tunnel = httpRequest({ hostname: '127.0.0.1', port, method: 'CONNECT', path: target.host + (target.port ? '' : ':443'), headers: { Host: target.host } });
    tunnel.once('error', error => finish(error));
    tunnel.once('response', () => finish(new Error('tunnel_failed')));
    tunnel.once('connect', (response, connected, head) => {
      socket = connected;
      socket.once('error', error => finish(error));
      if (response.statusCode !== 200) return finish(new Error('tunnel_failed'));
      if (head.length) socket.unshift(head);
      secure = tlsConnect({ socket, host: target.hostname, servername: isIP(target.hostname) ? undefined : target.hostname, rejectUnauthorized: true, ...(targetCa ? { ca: targetCa } : {}) });
      secure.once('error', error => finish(error));
      secure.once('secureConnect', () => {
        agent = new Agent({ keepAlive: false });
        agent.createConnection = () => secure;
        request = httpsRequest(target, { agent, headers: { Accept: 'application/json', 'User-Agent': 'niuniu-proxy-check/1.0' } }, response => {
          if (response.statusCode !== 200) return finish(new Error('target_failed'));
          const chunks = []; let size = 0;
          response.on('data', chunk => { size += chunk.length; if (size > 8192) finish(new Error('target_failed')); else chunks.push(chunk); });
          response.once('error', error => finish(error));
          response.once('end', () => {
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString());
              if (!isIP(data.ip)) throw new Error('target_failed');
              finish(null, data.ip);
            } catch { finish(new Error('target_failed')); }
          });
        });
        request.once('error', error => finish(error)); request.end();
      });
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort(); else tunnel.end();
  });
}

export async function probeProxy(proxy, { signal, preProxy, enginePath = process.env.PROXY_ENGINE_PATH || 'sing-box', targetUrl = 'https://api.ipify.org/?format=json', targetCa, timeoutMs = 10000 } = {}) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let child, closed, engineError = '', spawnError, configDirectory;
  const stopEngine = async () => {
    if (!child || !closed) return;
    child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), 500); kill.unref();
    await closed; clearTimeout(kill);
  };
  const started = performance.now();
  const result = { status: 'unavailable', latency_ms: null, exit_ip: null, error: null, checked_at: new Date().toISOString() };
  try {
    const target = new URL(targetUrl);
    if (target.protocol !== 'https:') throw new Error('target_failed');
    const port = await freePort(); combined.throwIfAborted();
    // Node uses a socket pair for child stdio on Linux; reopening /dev/stdin
    // fails with ENXIO. Use private files on the container's writable tmpfs.
    configDirectory = mkdtempSync(join(tmpdir(), 'niuniu-proxy-probe-'));
    const configPath = join(configDirectory, 'config.json');
    const primary = probeOutbound(proxy), outbounds = [primary];
    if (preProxy) {
      outbounds.unshift({ ...probeOutbound(preProxy), tag: 'pre' });
      primary.detour = 'pre';
    }
    writeFileSync(configPath, JSON.stringify({ log: { level: 'error', timestamp: false },
      inbounds: [{ type: 'http', listen: '127.0.0.1', listen_port: port }],
      outbounds, route: { final: 'probe' } }), { mode: 0o600, flag: 'wx' });
    child = spawn(enginePath, ['run', '-c', configPath], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
    let didExit = false;
    closed = new Promise(resolve => child.once('close', () => { didExit = true; resolve(); }));
    child.once('error', error => { spawnError = error; });
    child.stderr.on('data', chunk => { engineError = (engineError + chunk.toString()).slice(-8192); });
    await waitForEngine(port, combined, () => didExit || spawnError);
    const requestStarted = performance.now();
    result.exit_ip = await requestThroughEngine(port, target, combined, targetCa);
    result.latency_ms = Math.max(1, Math.round(performance.now() - requestStarted));
    result.status = 'available';
  } catch (error) {
    await stopEngine();
    const details = engineError + ' ' + (error?.message || '');
    if (signal?.aborted) { result.status = 'cancelled'; result.error = '验证已取消'; }
    else if (spawnError?.code === 'ENOENT') { result.status = 'error'; result.error = '服务端未安装代理验证引擎，请重新构建服务'; }
    else if (['EACCES', 'EPERM'].includes(spawnError?.code)) { result.status = 'error'; result.error = '代理验证引擎没有执行权限，请检查安装文件权限'; }
    else if (['EACCES', 'EPERM', 'EROFS', 'ENOSPC'].includes(error?.code)) { result.status = 'error'; result.error = '无法写入代理验证临时配置，请检查服务端临时目录权限和空间'; }
    else if (/authentication|authenticate|authorization|407|invalid password|auth failed/i.test(details)) result.error = '代理认证失败，请检查用户名和密码';
    else if (/certificate|x509|tls.*handshake/i.test(details)) result.error = 'TLS 证书或握手失败，请检查 SNI 和证书配置';
    else if (/connection refused/i.test(details)) result.error = '代理拒绝连接，请检查地址、端口和服务状态';
    else if (/no such host|lookup .* failed|name resolution/i.test(details)) result.error = '代理域名解析失败';
    else if (deadline.aborted) { result.status = 'timeout'; result.error = `验证超时（${timeoutMs / 1000} 秒），代理或检测目标未响应`; }
    else if (/target_failed/.test(details)) result.error = '检测目标响应异常，请稍后重试';
    else if (/engine_failed/.test(details)) { result.status = 'error'; result.error = '代理验证引擎启动失败，请检查服务配置'; }
    else result.error = '代理连接或转发失败，请检查节点配置与网络';
  } finally {
    await stopEngine();
    if (configDirectory) rmSync(configDirectory, { recursive: true, force: true });
  }
  result.elapsed_ms = Math.round(performance.now() - started);
  return result;
}
