const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const helperPath = path.resolve(__dirname, "../../src-tauri/browser-extension/shardx-notification-bridge/unread-count.js");
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(helperPath, "utf8"), context, { filename: helperPath });
const { countUnreadMarkers, parseUnreadLabel } = context.ShardXUnreadCount;

test("parses numeric unread labels and treats an unread dot as one", () => {
  assert.equal(parseUnreadLabel("3 unread messages"), 3);
  assert.equal(parseUnreadLabel("1,234 unread messages"), 1234);
  assert.equal(parseUnreadLabel("1.2k unread messages"), 1200);
  assert.equal(parseUnreadLabel("未读消息"), 1);
  assert.equal(parseUnreadLabel("0 unread messages"), 0);
});

test("sums chats once, takes the strongest duplicate marker, and ignores hidden nodes", () => {
  const firstChat = {};
  const secondChat = {};
  assert.equal(countUnreadMarkers([
    { row: firstChat, label: "2 unread messages", visible: true },
    { row: firstChat, label: "2", visible: true },
    { row: secondChat, label: "unread", visible: true },
    { row: {}, label: "9 unread", visible: false },
  ]), 3);
});

test("caps the total to a representable taskbar badge count", () => {
  assert.equal(countUnreadMarkers([
    { row: {}, label: "9000", visible: true },
    { row: {}, label: "9000", visible: true },
  ]), 9999);
});

test("title count includes off-screen chats without depending on notification permission", () => {
  assert.equal(context.ShardXUnreadCount.titleUnreadCount("(23) WhatsApp"), 23);
  assert.equal(context.ShardXUnreadCount.titleUnreadCount("(1,234) WhatsApp"), 1234);
  assert.equal(context.ShardXUnreadCount.titleUnreadCount("WhatsApp"), 0);
  assert.equal(context.ShardXUnreadCount.titleUnreadCount("(99) Other application"), 0);
});

test('title total covers virtualized chats and rejects unrelated titles', () => {
  const { titleUnreadCount } = context.ShardXUnreadCount;
  assert.equal(titleUnreadCount('(37) WhatsApp'), 37);
  assert.equal(titleUnreadCount('(1,234) WhatsApp'), 1234);
  assert.equal(titleUnreadCount('WhatsApp'), 0);
  assert.equal(titleUnreadCount('(20) Other page'), 0);
  assert.equal(titleUnreadCount('(100000) WhatsApp'), 9999);
});
