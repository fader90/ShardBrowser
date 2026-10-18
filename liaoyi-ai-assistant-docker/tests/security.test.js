import test from "node:test";
import assert from "node:assert/strict";
import { allowAdminOrigin, createAuthGuard, createCaptchaGuard, validBearer } from "../security.js";

function request(headers={}, remoteAddress="127.0.0.1") {
  return { headers, socket: { remoteAddress } };
}

test("管理接口只接受同源 Origin，并拒绝跨站 Fetch", () => {
  const sameOrigin = request({host:"admin.example", origin:"https://admin.example", "sec-fetch-site":"same-origin"});
  assert.equal(allowAdminOrigin(sameOrigin), true);
  assert.equal(allowAdminOrigin(request({host:"admin.example", origin:"https://evil.example", "sec-fetch-site":"same-origin"})), false);
  assert.equal(allowAdminOrigin(request({host:"admin.example", origin:"https://admin.example", "sec-fetch-site":"cross-site"})), false);
  assert.equal(allowAdminOrigin(request({host:"admin.example", origin:"http://admin.example:443"})), false);
  assert.equal(allowAdminOrigin(request({host:"admin.example"})), true);
});

test("令牌使用恒定时间比较，错误尝试按来源限流，成功令牌不受影响", () => {
  const token = "test-admin-token-123456789012345678";
  assert.equal(validBearer(request({authorization:`Bearer ${token}`}), token), true);
  const now = {value: 0};
  const guard = createAuthGuard({limit:2, windowMs:1000, now:()=>now.value});
  const bad = request({authorization:"Bearer wrong"});
  assert.equal(guard(bad, token).status, 401);
  assert.equal(guard(bad, token).status, 401);
  assert.equal(guard(bad, token).status, 429);
  assert.equal(guard(request({authorization:`Bearer ${token}`}), token).authorized, true);
  now.value = 1001;
  assert.equal(guard(bad, token).status, 401);
});

test("验证码在连续失败后启用、一次性消费并过期", () => {
  let now=0;
  const guard=createCaptchaGuard({threshold:2,ttlMs:100,now:()=>now});
  const req=request({},"10.0.0.1");
  assert.equal(guard.required(req),false);
  guard.recordFailure(req);guard.recordFailure(req);
  assert.equal(guard.required(req),true);
  const challenge=guard.issue(req);
  assert.match(challenge.question,/^\d+ \+ \d+ = \?$/);
  assert.equal(guard.verify(req,challenge.id,"0"),false);
  const sum=challenge.question.match(/^(\d+) \+ (\d+)/).slice(1).map(Number).reduce((a,b)=>a+b,0);
  assert.equal(guard.verify(req,challenge.id,String(sum)),true);
  assert.equal(guard.required(req),false);
  assert.equal(guard.verify(req,challenge.id,String(sum)),false);
  const next=guard.issue(req);now=101;assert.equal(guard.verify(req,next.id,"1"),false);
});
