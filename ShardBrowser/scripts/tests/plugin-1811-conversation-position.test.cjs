const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const root = process.env.NIUNIU_POSITION_ROOT || path.join(__dirname, "../../src-tauri/browser-extension/shardx-web-assistant");
const modulePath = path.join(root, "conversation-position.js");

test("发布脚本和页面入口实际接入账号/会话阅读位置模块", () => {
  assert.ok(fs.existsSync(modulePath), "缺少跨账号/会话的阅读位置模块");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json")));
  const scripts = manifest.content_scripts.flatMap(item => item.js || []);
  assert.ok(scripts.indexOf("conversation-position.js") < scripts.indexOf("content.js"));
  assert.ok(scripts.includes("conversation-position.js"));
  assert.match(fs.readFileSync(path.join(root, "content.js"), "utf8"), /NiuniuConversationPosition\?\.create/);
  const sourceRoot = path.join(__dirname, "../../../shardx-web-assistant-local");
  assert.equal(fs.readFileSync(modulePath, "utf8"), fs.readFileSync(path.join(sourceRoot, "conversation-position.js"), "utf8"));
});

if (fs.existsSync(modulePath)) {
  const sandbox = { module: { exports: {} } };
  require("node:vm").runInNewContext(fs.readFileSync(modulePath, "utf8"), sandbox, { filename: modulePath });
  const { create } = sandbox.module.exports;
  function fixture(seed = { entries: [] }) {
    const dom = new JSDOM("<main><section></section></main>");
    const win = dom.window, doc = win.document;
    let clock = 1000, pending = [], store = structuredClone(seed), account = "account-A", chat = "chat-A";
    let pane, messages, hidden = false;
    Object.defineProperty(doc, "hidden", { get: () => hidden });
    function mount(ids = ["one", "two", "three"], height = 2000) {
      pane = doc.createElement("section");
      doc.querySelector("main").replaceChildren(pane);
      pane.scrollTop = 400;
      Object.defineProperty(pane, "clientHeight", { value: 500, configurable: true });
      Object.defineProperty(pane, "scrollHeight", { value: height, configurable: true });
      pane.getBoundingClientRect = () => ({ top: 100, bottom: 600, height: 500 });
      messages = ids.map((id, i) => {
        const node = doc.createElement("div");
        node.setAttribute("data-testid", "msg-container");
        node.setAttribute("data-id", id);
        node.y = 350 + i * 180;
        node.getBoundingClientRect = () => ({
          top: node.y - pane.scrollTop + 100, bottom: node.y - pane.scrollTop + 280,
          height: 180,
        });
        pane.append(node);
        return node;
      });
      return pane;
    }
    mount();
    const controller = create({
      window: win, document: doc,
      now: () => clock,
      setTimer: fn => { pending.push(fn); return fn; },
      clearTimer: fn => { pending = pending.filter(item => item !== fn); },
      getSurface: () => ({ element: pane, token: chat }),
      resolveContext: async () => ({ accountId: account, conversationId: chat }),
      read: () => structuredClone(store),
      write: value => { store = structuredClone(value); },
    });
    async function tick(ms = 200) {
      clock += ms;
      const callbacks = pending; pending = [];
      for (const callback of callbacks) callback();
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    }
    return {
      win, doc, controller, mount, tick,
      get pane() { return pane; }, get messages() { return messages; },
      get store() { return store; },
      setContext(a, c) { account = a; chat = c; },
      async open(a, c, ids, height) {
        account = a; chat = c; mount(ids, height);
        await controller.refresh(true); await tick();
      },
      async hide() {
        hidden = true; doc.dispatchEvent(new win.Event("visibilitychange")); await tick();
      },
      async show() {
        hidden = false; doc.dispatchEvent(new win.Event("visibilitychange")); await tick();
      },
      scroll(top) { pane.scrollTop = top; pane.dispatchEvent(new win.Event("scroll")); },
      intent() { pane.dispatchEvent(new win.WheelEvent("wheel", { bubbles: true })); },
      dispose() { controller.destroy(); dom.window.close(); },
    };
  }

  test("消息锚点抵抗虚拟列表 scrollHeight/scrollTop 改变，保持像素偏移", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    const offset = f.messages[0].getBoundingClientRect().top - 100;
    await f.open("account-A", "chat-B");
    await f.open("account-A", "chat-A", ["one", "two", "three"], 4200);
    f.messages.forEach(node => { node.y += 900; });
    await f.tick();
    assert.equal(f.messages[0].getBoundingClientRect().top - 100, offset);
    assert.equal(f.pane.scrollTop, 1300);
    f.dispose();
  });

  test("同一会话在两个登录账号间独立保存，未知身份不串用", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    await f.open("account-B", "chat-A");
    f.intent(); f.scroll(650); f.controller.checkpoint();
    await f.open("account-A", "chat-A");
    assert.equal(f.pane.scrollTop, 400);
    assert.equal(f.store.entries.length, 2);
    await f.open("", "chat-A");
    f.scroll(800); f.controller.checkpoint();
    assert.equal(f.store.entries.length, 2);
    f.dispose();
  });

  test("隐藏期间的自动跳底不覆盖位置，重新显示后恢复", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    await f.hide(); f.scroll(1500);
    await f.show();
    assert.equal(f.pane.scrollTop, 400);
    f.dispose();
  });

  test("恢复窗口内图片或译文增高继续对齐同一消息", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    await f.hide(); await f.show();
    f.messages.forEach(node => { node.y += 317; });
    await f.tick();
    assert.equal(f.pane.scrollTop, 717);
    f.dispose();
  });

  test("用户主动滚轮立即中止恢复，不抢夺用户阅读位置", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    await f.hide(); await f.show();
    f.intent(); f.scroll(650);
    await f.tick();
    assert.equal(f.pane.scrollTop, 650);
    assert.equal(f.controller.status().restoring, false);
    f.dispose();
  });

  test("切换中不把新会话的 DOM 记录到旧会话", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    f.setContext("account-A", "chat-B"); f.mount(["other"]); f.scroll(700);
    f.controller.checkpoint();
    await f.controller.refresh(true);
    await f.open("account-A", "chat-A");
    assert.equal(f.pane.scrollTop, 400);
    f.dispose();
  });

  test("旧异步身份响应晚到时不恢复到新会话", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    await f.open("account-A", "chat-B");
    f.setContext("account-A", "chat-A");
    const oldPane = f.mount();
    const pending = f.controller.refresh(true);
    f.setContext("account-B", "chat-C"); f.mount(["new"]);
    await pending;
    assert.equal(f.pane.scrollTop, 400);
    assert.notEqual(f.pane, oldPane);
    f.dispose();
  });

  test("第一页找不到旧锚点时有界加载，加载后按 ID 恢复而不是套旧 scrollTop", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    await f.open("account-A", "chat-B");
    await f.open("account-A", "chat-A", ["newer"], 5000);
    assert.equal(f.pane.scrollTop, 0);
    const target = f.doc.createElement("div");
    target.setAttribute("data-testid", "msg-container"); target.setAttribute("data-id", "one");
    target.getBoundingClientRect = () => ({ top: 1050 - f.pane.scrollTop, bottom: 1230 - f.pane.scrollTop });
    f.pane.append(target);
    await f.tick(800);
    assert.equal(target.getBoundingClientRect().top - 100, -50);
    f.dispose();
  });

  test("保存后重建 controller 能恢复；损坏存储、存储失败不影响聊天", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    const saved = f.store; f.dispose();
    const g = fixture(saved);
    g.pane.scrollTop = 1200;
    await g.controller.refresh(true); await g.tick();
    assert.equal(g.pane.scrollTop, 400);
    g.dispose();
    const bad = fixture({ entries: [{ key: "__proto__", anchors: "broken" }, null] });
    await bad.controller.refresh(true);
    assert.doesNotThrow(() => bad.controller.checkpoint());
    bad.dispose();
  });

  test("列表确实位于底部时跟随新内容，不把历史阅读误判为底部", async () => {
    const f = fixture();
    f.messages.forEach(node => { node.y += 1100; });
    f.pane.scrollTop = 1500;
    await f.controller.refresh(true); f.controller.checkpoint();
    await f.hide();
    Object.defineProperty(f.pane, "scrollHeight", { value: 2400, configurable: true });
    await f.show();
    assert.equal(f.pane.scrollTop, 1900);
    f.dispose();
  });

  test("首锚点被移除时使用下一可见消息，不依赖正文或重复文本", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    await f.hide();
    f.messages[0].remove();
    f.messages[1].y += 110;
    await f.show();
    assert.equal(f.pane.scrollTop, 510);
    f.dispose();
  });

  test("连续100次账号/会话切换与布局增高保持各自锚点", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    for (let i = 0; i < 100; i++) {
      await f.open(`account-${i % 3}`, `chat-${i % 5}`);
      f.intent(); f.scroll(400 + i % 3 * 15); f.controller.checkpoint();
      const expected = f.messages[0].getBoundingClientRect().top;
      await f.hide();
      f.messages.forEach(node => { node.y += 200 + i; });
      await f.show();
      assert.equal(f.messages[0].getBoundingClientRect().top, expected, `switch ${i}`);
    }
    assert.ok(f.store.entries.length <= 16);
    f.dispose();
  });

  test("原生跳底按钮和插件快捷滚动可接管尚在恢复的视口", async () => {
    for (const id of ["main", "shardx-quick-scroll-controls", "shardx-history-toolbar"]) {
      const f = fixture();
      await f.controller.refresh(true); f.controller.checkpoint();
      await f.hide(); await f.show();
      const parent = f.doc.createElement("div"); parent.id = id;
      const button = f.doc.createElement("button"); parent.append(button); f.doc.body.append(parent);
      button.dispatchEvent(new f.win.Event("pointerdown", { bubbles: true }));
      f.scroll(550); await f.tick();
      assert.equal(f.controller.status().restoring, false, id);
      assert.equal(f.pane.scrollTop, 550, id);
      f.dispose();
    }
  });

  test("恢复超时和消息不可用不会无限向上加载或覆盖原书签", async () => {
    const f = fixture();
    await f.controller.refresh(true); f.controller.checkpoint();
    const before = structuredClone(f.store.entries[0]);
    await f.open("account-A", "chat-B");
    await f.open("account-A", "chat-A", ["newer"], 8000);
    for (let i = 0; i < 18; i++) await f.tick(800);
    assert.equal(f.controller.status().result, "anchor-unavailable");
    f.scroll(500); f.controller.checkpoint();
    assert.deepEqual(f.store.entries.find(x => x.key === before.key).anchors, before.anchors);
    f.intent(); f.scroll(400); f.controller.checkpoint();
    assert.equal(f.controller.status().result, "user-controlled");
    f.dispose();
  });

  test("超过200条记录会收敛，且不保存消息正文", async () => {
    const f = fixture();
    for (let i = 0; i < 215; i++) {
      await f.open(`account-${i}`, "same-chat");
      f.controller.checkpoint();
    }
    assert.equal(f.store.entries.length, 200);
    assert.equal(Object.keys(f.store.entries[0]).sort().join(","), "anchors,at,bottom,key");
    assert.equal(Object.keys(f.store.entries[0].anchors[0]).sort().join(","), "id,offset");
    f.dispose();
  });
}
