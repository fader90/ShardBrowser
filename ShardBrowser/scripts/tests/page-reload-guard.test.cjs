const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const desktopRoot = path.resolve(__dirname, "../..");
const sources = [
  path.resolve(desktopRoot, "../shardx-web-assistant-local/content.js"),
  path.join(desktopRoot, "src-tauri/browser-extension/shardx-web-assistant/content.js"),
];

test("extension invalidation never reloads the open WhatsApp document", () => {
  const contents = sources.map((file) => fs.readFileSync(file, "utf8"));
  assert.equal(contents[0], contents[1], "standalone and embedded extension sources must match");
  for (const source of contents) {
    assert.doesNotMatch(source, /window\.location\.reload\s*\(/);
    assert.doesNotMatch(source, /\.refresh-extension\b/);
    assert.match(source, /当前页面不会自动刷新/);
  }
});
