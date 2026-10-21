// Run with Node and Playwright installed (or set PLAYWRIGHT_MODULE to its entry).
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { createServer } from "vite";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../../", import.meta.url));
const server = await createServer({ root, server: { port: 0, strictPort: false, fs: { allow: [root, realpathSync(`${root}/node_modules`)] } } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${server.resolvedUrls.local[0]}tests/network-check/`);
  assert.deepEqual(await page.evaluate(() => window.timezoneDefaults), {
    fresh: "Asia/Shanghai",
    legacy: "Asia/Shanghai",
  });
  const timezone = page.locator("button").filter({ hasText: "Asia/Shanghai" }).first();
  await timezone.waitFor();
  await timezone.click();
  await page.getByRole("button", { name: "自动（按代理地理位置）", exact: true }).waitFor();
  const verify = () => page.getByRole("button", { name: "验证", exact: true });
  const result = (ip) => page.getByText(`IP ${ip} · 42 ms`, { exact: true });
  const batchReady = () => page.waitForFunction(() => [...document.querySelectorAll("button")]
    .some((b) => b.getAttribute("aria-label") === "全部验证" && !b.disabled));
  await verify().click();
  await result("198.51.100.9").waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.command === "network_check").at(-1).args.entry), null);

  const select = page.getByRole("button", { name: /直连/ });
  await select.click();
  await page.getByRole("button", { name: "slow.example · slow.example:1080" }).click();
  await verify().click();
  await page.waitForFunction(() => window.pending.length === 1);
  assert.equal(await page.getByRole("button", { name: "验证中…", exact: true }).isDisabled(), true);
  await page.getByRole("button", { name: "slow.example · slow.example:1080" }).click();
  await page.getByRole("button", { name: /直连/ }).click();
  await page.evaluate(() => window.pending.shift()({ ip: "192.0.2.99", latency_ms: 999, country_code: "" }));
  assert.equal(await page.getByText(/192\.0\.2\.99/).count(), 0);
  await verify().click();
  await result("198.51.100.9").waitFor();
  assert.equal(await select.getAttribute("aria-expanded"), null);

  await select.click();
  await page.getByRole("button", { name: "proxy.example · proxy.example:1080" }).click();
  await verify().click();
  await result("203.0.113.42").waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.command === "network_check").at(-1).args.entry.host), "proxy.example");
  // A click on verification must not toggle the sibling proxy picker.
  assert.equal(await page.getByRole("button", { name: "新建代理", exact: true }).count(), 0);

  await page.getByRole("button", { name: "editor", exact: true }).click();
  await verify().click();
  await result("203.0.113.42").waitFor();
  const host = page.getByRole("textbox", { name: "主机", exact: true });
  await host.fill("fail.example");
  assert.equal(await result("203.0.113.42").count(), 0);
  await verify().click();
  await page.getByText("验证失败：Proxy authentication failed", { exact: true }).waitFor();
  await host.fill("");
  assert.equal(await verify().isDisabled(), true);
  await page.getByRole("button", { name: "取消", exact: true }).click();

  await page.getByRole("button", { name: "bulk", exact: true }).click();
  assert.equal(await verify().isDisabled(), true);
  await page.getByRole("textbox").fill("proxy.example:1080\nfail.example:1080");
  await verify().click();
  await page.getByText("203.0.113.42", { exact: true }).waitFor();
  await page.getByText("验证失败：Proxy authentication failed", { exact: true }).waitFor();
  await page.getByText("42 ms", { exact: true }).waitFor();
  await batchReady();
  assert.equal(await verify().count(), 2);
  await page.getByRole("button", { name: "✓ 只保留可用的", exact: true }).click();
  await page.getByRole("button", { name: "导入 1 个", exact: true }).waitFor();
  assert.equal(await page.getByRole("checkbox").nth(1).isChecked(), true);
  assert.equal(await page.getByRole("checkbox").nth(2).isChecked(), false);
  if (process.env.NETWORK_CHECK_SCREENSHOT) await page.screenshot({ path: process.env.NETWORK_CHECK_SCREENSHOT });
  await page.getByRole("button", { name: "全部验证", exact: true }).click();
  await page.getByText("验证失败：Proxy authentication failed", { exact: true }).waitFor();
  await batchReady();
  await page.getByRole("button", { name: "测试 TCP/UDP", exact: true }).click();
  await page.getByText("TCP 55 ms", { exact: true }).first().waitFor();
  await batchReady();
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.command === "proxy_full_test").length), 2);
  const saveCalls = await page.evaluate(() => window.calls.filter(c => c.command === "proxy_bulk_save"));
  assert.equal(saveCalls.length, 0, "Verification must not save proxy data");
  assert.deepEqual(errors, []);
  console.log("PASS: direct IP, selected proxy, stale response, edited fields, failure/retry, bulk verify/filter, TCP/UDP regression, and no implicit save");
} finally {
  await browser?.close();
  await server.close();
}
