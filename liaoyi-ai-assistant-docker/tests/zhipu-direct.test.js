import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

test("智谱翻译、测试及模型列表绕过代理，其他供应商保留代理和热更新", {timeout: 30000}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhipu-direct-"));
  const runtimePath = path.join(dir, "runtime.json");
  const hits = [];
  const upstream = http.createServer((req, res) => {
    hits.push(req.url);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(req.url.endsWith("/models")
      ? {data: [{id: "sample-model"}]}
      : {choices: [{message: {content: "测试译文"}}]}));
  });
  const upstreamPort = await listen(upstream);
  // 拒绝握手的 SOCKS5 服务：经过代理的请求必定失败，直连请求仍可成功。
  let proxyConnections = 0;
  const sockets = new Set();
  const proxy = net.createServer(socket => {
    proxyConnections++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.once("data", () => socket.end(Buffer.from([5, 255])));
  });
  const proxyPort = await listen(proxy);
  const listener = net.createServer();
  const gatewayPort = await listen(listener);
  await new Promise(resolve => listener.close(resolve));
  const base = `http://127.0.0.1:${upstreamPort}/custom`;
  // 供应商共用一个自定义地址，确保路由依据供应商，而非域名猜测。
  const secrets = {
    ZHIPU_API_KEY: "sample-zhipu-key", ZHIPU_API_BASE_URL: base,
    GROQ_API_KEY: "sample-groq-key", GROQ_API_BASE_URL: base,
    GEMINI_API_KEY: "sample-gemini-key", GEMINI_API_BASE_URL: base,
    OPENAI_API_KEY: "sample-openai-key", OPENAI_MODELS_URL: `${base}/models`,
  };
  const configuredProxy = `socks5://127.0.0.1:${proxyPort}`;
  const save = (provider, fallbackOrder = [], proxyValue) => fs.writeFileSync(runtimePath, JSON.stringify({
    translationService: {provider, fallbackOrder},
    secrets: {...secrets, ...(proxyValue === undefined ? {} : {SOCKS5_PROXY: proxyValue})},
  }));
  save("zhipu");
  const token = "sample-zhipu-direct-test-token-1234567890";
  const child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {...process.env, PORT: String(gatewayPort), DB_PATH: path.join(dir, "db.sqlite"),
      CACHE_API_TOKEN: token, BACKUP_ADMIN_TOKEN: token, RUNTIME_CONFIG_PATH: runtimePath,
      RUNTIME_MODEL_CONFIG_PATH: "", SOCKS5_PROXY: configuredProxy},
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", data => logs += data);
  child.stderr.on("data", data => logs += data);
  t.after(async () => {
    if (child.exitCode === null) {
      const ended = once(child, "exit"); child.kill("SIGTERM"); await ended;
    }
    for (const socket of sockets) socket.destroy();
    upstream.closeAllConnections();
    await Promise.all([new Promise(resolve => proxy.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const url = `http://127.0.0.1:${gatewayPort}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${url}/health`)).ok) { ready = true; break; } } catch {}
    if (child.exitCode !== null) throw Error(`服务启动失败：${logs}`);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.ok(ready, logs);
  const post = async (route, body) => {
    const response = await fetch(url + route, {method: "POST", headers: {
      "Content-Type": "application/json", Authorization: `Bearer ${token}`,
    }, body: JSON.stringify(body)});
    return {status: response.status, body: await response.json()};
  };
  const input = {text: "Hello", source: "en", target: "zh-CN"};

  // 环境变量代理和 runtime.json 热覆盖代理均不能影响智谱的三个入口。
  for (const proxyValue of [undefined, configuredProxy]) {
    save("zhipu", [], proxyValue);
    const before = proxyConnections;
    for (const [route, body] of [
      ["/v1/translate", input],
      ["/admin/api/translation-test", {direction: "incoming"}],
      ["/admin/api/translation-models", {provider: "zhipu"}],
    ]) {
      const result = await post(route, body);
      assert.equal(result.status, 200, JSON.stringify(result));
      if (route.endsWith("models")) assert.equal(result.body.models[0].id, "sample-model");
      else assert.equal(result.body.text, "测试译文");
    }
    assert.equal(proxyConnections, before, "智谱不应连接 SOCKS5 服务");
  }

  // Groq 失败后进入智谱兜底时，也必须重新选择直连。
  save("groq", ["zhipu"], configuredProxy);
  const beforeFallback = proxyConnections;
  const fallback = await post("/v1/translate", input);
  assert.equal(fallback.status, 200, JSON.stringify(fallback));
  assert.equal(fallback.body.text, "测试译文");
  assert.ok(proxyConnections > beforeFallback, "Groq 应尝试 SOCKS5 代理");

  save("groq", [], configuredProxy);
  for (const [route, body] of [
    ["/v1/translate", input],
    ["/admin/api/translation-models", {provider: "groq"}],
    ["/admin/api/translation-models", {provider: "gemini"}],
    ["/v1/ai/models", {provider: "openai-chat", kind: "text"}],
  ]) {
    const before = proxyConnections, upstreamBefore = hits.length;
    const result = await post(route, body);
    assert.equal(result.status, 502, JSON.stringify(result));
    assert.ok(proxyConnections > before, "其他上游应连接 SOCKS5 服务");
    assert.equal(hits.length, upstreamBefore, "代理失败时不能偷偷直连其他供应商");
  }

  // 其他供应商仍可通过热配置清空代理；再次启用后智谱仍直连。
  save("groq", [], "");
  assert.equal((await post("/v1/translate", input)).status, 200);
  save("zhipu", [], configuredProxy);
  const before = proxyConnections;
  assert.equal((await post("/v1/translate", input)).status, 200);
  assert.equal(proxyConnections, before);
});
