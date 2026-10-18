import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import {fetchWithSocks5, parseSocks5Proxy, socks5ProxyStatus} from "../proxy.js";
import {validateConfig} from "../runtime-config.js";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise(resolve => server.close(() => resolve()));
}

function socks5Server() {
  return net.createServer(socket => {
    let buffer = Buffer.alloc(0), stage = "greeting";
    const onData = data => {
      buffer = Buffer.concat([buffer, data]);
      if (stage === "greeting") {
        if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
        if (buffer[0] !== 5) return socket.destroy();
        buffer = buffer.subarray(2 + buffer[1]);
        socket.write(Buffer.from([5, 0]));
        stage = "request";
      }
      if (stage !== "request" || buffer.length < 4) return;
      const addressType = buffer[3];
      let addressLength;
      if (addressType === 1) addressLength = 4;
      else if (addressType === 3) {
        if (buffer.length < 5) return;
        addressLength = 1 + buffer[4];
      } else if (addressType === 4) addressLength = 16;
      else return socket.destroy();
      const requestLength = 4 + addressLength + 2;
      if (buffer.length < requestLength) return;
      let offset = 4, host;
      if (addressType === 1) { host = Array.from(buffer.subarray(offset, offset + 4)).join("."); offset += 4; }
      else if (addressType === 3) { const length = buffer[offset++]; host = buffer.subarray(offset, offset + length).toString(); offset += length; }
      else { host = "::1"; offset += 16; }
      const port = buffer.readUInt16BE(offset), remainder = buffer.subarray(requestLength);
      socket.removeListener("data", onData);
      const upstream = net.connect(port, host, () => {
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
        if (remainder.length) upstream.write(remainder);
        socket.pipe(upstream); upstream.pipe(socket);
      });
      upstream.on("error", () => socket.destroy());
    };
    socket.on("data", onData);
  });
}

test("SOCKS5配置支持主机、端口和URL编码认证，不返回明文", () => {
  assert.deepEqual(parseSocks5Proxy("socks5://proxy.example:1081"), {type:5,host:"proxy.example",port:1081});
  assert.deepEqual(parseSocks5Proxy("socks5://user%40id:pass%3Aword@proxy.example"), {type:5,host:"proxy.example",port:1080,userId:"user@id",password:"pass:word"});
  assert.deepEqual(parseSocks5Proxy("proxy.example:1082"), {type:5,host:"proxy.example",port:1082});
  assert.deepEqual(socks5ProxyStatus("socks5://proxy.example:1080"), {configured:true,valid:true});
  assert.match(socks5ProxyStatus("http://proxy.example:8080").error, /socks5/);
  assert.throws(() => parseSocks5Proxy("socks5://user@proxy.example:1080"), /同时填写/);
  assert.throws(() => validateConfig({secrets:{SOCKS5_PROXY:"http://proxy.example:8080"}}), /socks5/);
  assert.doesNotThrow(() => validateConfig({secrets:{SOCKS5_PROXY:"socks5://proxy.example:1080"}}));
});

test("所有标准fetch请求可通过SOCKS5代理转发", async t => {
  const target = http.createServer((request, response) => { response.writeHead(200, {"Content-Type":"text/plain"}); response.end("through socks5"); });
  const proxy = socks5Server();
  const targetPort = await listen(target), proxyPort = await listen(proxy);
  t.after(async () => { await close(proxy); await close(target); });
  const response = await fetchWithSocks5(`http://127.0.0.1:${targetPort}/sample`, {}, `socks5://127.0.0.1:${proxyPort}`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "through socks5");
});
