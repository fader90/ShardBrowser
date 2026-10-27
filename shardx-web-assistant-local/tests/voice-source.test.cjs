const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const contentSource = fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8');
const bridgeSource = fs.readFileSync(path.join(__dirname, '../page-bridge.js'), 'utf8');

function functionSource(source, name) {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}

function asyncFunctionSource(source, name) {
  const start = source.indexOf(`  async function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}

function bridgeFixture() {
  const windowListeners = new Map();
  const documentListeners = new Map();
  const posted = [];
  const blobs = new Map();
  const messageRoots = [];
  let fetchPayload = [];
  let nextUrl = 0;
  class FakeAudioContext {
    decodeAudioData(data) { return Promise.resolve(data); }
  }
  const window = {
    AudioContext: FakeAudioContext,
    crypto: webcrypto,
    addEventListener(type, listener) {
      const listeners = windowListeners.get(type) || [];
      listeners.push(listener);
      windowListeners.set(type, listeners);
    },
    postMessage(message) { posted.push(message); },
    fetch: async () => ({
      ok: true,
      headers: { get(name) { return name === 'content-type' ? 'application/octet-stream' : ''; } },
      clone() { return { arrayBuffer: async () => Uint8Array.from(fetchPayload).buffer }; },
    }),
  };
  const document = {
    querySelectorAll(selector) {
      return selector === '[data-testid="msg-container"]' ? messageRoots : [];
    },
    addEventListener(type, listener) {
      const listeners = documentListeners.get(type) || [];
      listeners.push(listener);
      documentListeners.set(type, listeners);
    },
  };
  const URL = {
    createObjectURL(blob) {
      const url = `blob:https://web.whatsapp.com/fixture-${++nextUrl}`;
      blobs.set(url, blob);
      return url;
    },
    revokeObjectURL() {},
  };
  const context = vm.createContext({
    window, document, URL, Map, Set, Uint8Array, DataView, TextDecoder, WeakSet,
    Date, Math, String, Number, Object, Array, Error, Promise, File: class File {},
    Blob, btoa, atob,
    fetch: async url => ({
      ok: blobs.has(url),
      status: blobs.has(url) ? 200 : 404,
      blob: async () => blobs.get(url),
    }),
  });
  vm.runInContext(bridgeSource, context);

  function messageRoot(id, mediaData) {
    const fiberNode = mediaData ? {
      __reactFiber$fixture: {
        memoizedProps: { message: { mediaData } },
        return: null,
      },
    } : null;
    const root = {
      innerText: mediaData ? `0:${String(mediaData.duration).padStart(2, '0')} sample voice 09:46` : '',
      getAttribute(name) { return name === 'data-id' ? id : ''; },
      closest(selector) { return selector === '[data-id]' ? root : null; },
      querySelectorAll(selector) { return selector === '*' && fiberNode ? [fiberNode] : []; },
    };
    messageRoots.push(root);
    return root;
  }
  function playButton(id) {
    const root = messageRoot(id);
    const button = {
      closest(selector) {
        if (selector.startsWith('button[') || selector.startsWith('button[data-testid')) return button;
        if (selector.includes('data-testid="msg-container"') || selector.includes('[data-id]')) return root;
        return null;
      },
    };
    return button;
  }
  function clickVoice(id) {
    const event = { target: playButton(id) };
    for (const listener of documentListeners.get('click') || []) listener(event);
  }
  function makeVoice(bytes) {
    return new Blob([Uint8Array.from(bytes)], { type: 'audio/ogg' });
  }
  async function request(action, payload, requestId) {
    const event = {
      source: window,
      data: {
        channel: 'shardx-web-assistant-compose-v1', type: 'request',
        token: 'fixture-token', requestId, action, payload,
      },
    };
    for (const listener of windowListeners.get('message') || []) listener(event);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = posted.findLast(message => message.type === 'response' && message.requestId === requestId);
      if (response) return response;
      await new Promise(resolve => setImmediate(resolve));
    }
    return undefined;
  }
  function decodeVoice(bytes) {
    return new FakeAudioContext().decodeAudioData(Uint8Array.from(bytes).buffer);
  }
  async function fetchVoice(bytes) {
    fetchPayload = bytes;
    return window.fetch('https://mmg.whatsapp.net/v/t62.7118-24/fixture');
  }
  return { URL, blobs, clickVoice, decodeVoice, fetchVoice, makeVoice, request, posted, registerMessage: messageRoot };
}

test('voice source prefers the selected message over a newer unrelated blob', () => {
  const selected = { url: 'blob:https://web.whatsapp.com/selected', createdAt: 1, messageId: 'message-selected' };
  const unrelated = { url: 'blob:https://web.whatsapp.com/unrelated', createdAt: 2, messageId: 'message-other' };
  const context = vm.createContext({
    voiceBlobUrls: new Map([[selected.url, selected], [unrelated.url, unrelated]]),
    messageId: node => node?.getAttribute?.('data-id') || '',
  });
  vm.runInContext(`${functionSource(contentSource, 'voiceMessageRoot')}\n${functionSource(contentSource, 'voiceSource')}\n`, context);
  const root = { querySelectorAll() { return []; }, getAttribute(name) { return name === 'data-id' ? 'message-selected' : ''; } };
  const playButton = {
    root,
    closest() { return root; },
    getAttribute() { return ''; },
  };
  assert.equal(context.voiceSource(playButton), selected.url);
});

test('voice source ignores a newer unbound global Blob when the selected message has no source', () => {
  const older = { url: 'blob:https://web.whatsapp.com/older', createdAt: 1, messageId: '' };
  const latest = { url: 'blob:https://web.whatsapp.com/latest', createdAt: 2, messageId: '' };
  const context = vm.createContext({
    voiceBlobUrls: new Map([[older.url, older], [latest.url, latest]]),
    messageId: node => node?.getAttribute?.('data-id') || '',
  });
  vm.runInContext(`${functionSource(contentSource, 'voiceMessageRoot')}\n${functionSource(contentSource, 'voiceSource')}\n`, context);
  const root = { querySelectorAll() { return []; }, getAttribute(name) { return name === 'data-id' ? 'message-legacy' : ''; } };
  const playButton = { closest() { return root; }, getAttribute() { return ''; } };
  assert.equal(context.voiceSource(playButton), '');
});

test('audio read requests the selected message ID when the player has no direct source', async () => {
  const calls = [];
  const context = vm.createContext({
    voiceSource: () => '',
    messageId: () => 'message-5s',
    callComposeBridge: async (action, payload) => {
      calls.push({ action, payload });
      return { base64: 'fixture-audio', mimeType: 'audio/ogg' };
    },
  });
  vm.runInContext(asyncFunctionSource(contentSource, 'readVoiceAudio'), context);
  const audio = {};
  const root = { querySelector: () => null };
  const result = await context.readVoiceAudio(audio, root);
  assert.equal(result.base64, 'fixture-audio');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ action: 'read-audio-blob', payload: { messageId: 'message-5s' } }]);
});

test('audio read never fetches a Blob URL after message fingerprint validation fails', async () => {
  let directFetchCalled = false;
  const context = vm.createContext({
    voiceSource: () => 'blob:https://web.whatsapp.com/unverified',
    messageId: () => 'message-selected',
    callComposeBridge: async () => { throw new Error('无法验证这条语音与当前消息一致，拒绝跨消息读取。'); },
    fetch: async () => {
      directFetchCalled = true;
      return { ok: true, headers: { get: () => 'audio/ogg' }, arrayBuffer: async () => new ArrayBuffer(4) };
    },
  });
  vm.runInContext(asyncFunctionSource(contentSource, 'readVoiceAudio'), context);

  await assert.rejects(context.readVoiceAudio({}, { querySelector: () => null }), /无法验证这条语音/);
  assert.equal(directFetchCalled, false);
});

test('message playback associates distinct Blob files to their own WhatsApp message IDs', async () => {
  const fixture = bridgeFixture();
  fixture.clickVoice('message-14s');
  const firstUrl = fixture.URL.createObjectURL(fixture.makeVoice([1, 2, 3, 4, 5, 6, 7]));
  fixture.clickVoice('message-5s');
  const secondUrl = fixture.URL.createObjectURL(fixture.makeVoice([8, 9, 10]));

  const first = await fixture.request('read-audio-blob', { messageId: 'message-14s' }, 'read-first');
  const second = await fixture.request('read-audio-blob', { messageId: 'message-5s' }, 'read-second');
  assert.equal(first.ok, true, first.error);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual([...Buffer.from(first.result.base64, 'base64')], [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([...Buffer.from(second.result.base64, 'base64')], [8, 9, 10]);
  assert.notEqual(firstUrl, secondUrl);

  const mismatch = await fixture.request('read-audio-blob', { messageId: 'message-other' }, 'read-mismatch');
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /匹配|播放/);
});

test('equal-sized captured voice blobs bind to messages by WhatsApp media filehash', async () => {
  const fixture = bridgeFixture();
  const firstBytes = [0x4f, 0x67, 0x67, 0x53, 14, 1, 2, 3];
  const secondBytes = [0x4f, 0x67, 0x67, 0x53, 5, 9, 8, 7];
  const filehashFor = async bytes => Buffer.from(await webcrypto.subtle.digest('SHA-256', Uint8Array.from(bytes))).toString('base64');
  fixture.registerMessage('message-14s', {
    size: firstBytes.length,
    mimetype: 'audio/ogg',
    duration: 14,
    filehash: await filehashFor(firstBytes),
  });
  fixture.registerMessage('message-5s', {
    size: secondBytes.length,
    mimetype: 'audio/ogg',
    duration: 5,
    filehash: await filehashFor(secondBytes),
  });
  fixture.URL.createObjectURL(fixture.makeVoice(firstBytes));
  fixture.URL.createObjectURL(fixture.makeVoice(secondBytes));

  const first = await fixture.request('read-audio-blob', { messageId: 'message-14s' }, 'read-hash-14s');
  const second = await fixture.request('read-audio-blob', { messageId: 'message-5s' }, 'read-hash-5s');

  assert.equal(first.ok, true, first.error);
  assert.equal(second.ok, true, second.error);
  assert.equal(Buffer.from(first.result.base64, 'base64').length, Buffer.from(second.result.base64, 'base64').length);
  assert.deepEqual([...Buffer.from(first.result.base64, 'base64')], firstBytes);
  assert.deepEqual([...Buffer.from(second.result.base64, 'base64')], secondBytes);
});

test('an unbound captured Blob URL cannot be reused by different voice messages', async () => {
  const fixture = bridgeFixture();
  const bytes = [0x4f, 0x67, 0x67, 0x53, 7, 7, 7];
  const url = fixture.URL.createObjectURL(fixture.makeVoice(bytes));
  const first = await fixture.request('read-audio-blob', { url, messageId: 'message-first' }, 'read-unbound-first');
  const second = await fixture.request('read-audio-blob', { url, messageId: 'message-second' }, 'read-unbound-second');

  assert.equal(first.ok, false);
  assert.match(first.error, /无法验证这条语音与当前消息一致/);
  assert.equal(second.ok, false);
  assert.match(second.error, /无法验证这条语音与当前消息一致/);
});

test('a captured Blob URL already assigned to another message is rejected', async () => {
  const fixture = bridgeFixture();
  fixture.clickVoice('message-original');
  const url = fixture.URL.createObjectURL(fixture.makeVoice([0x4f, 0x67, 0x67, 0x53, 8]));
  const response = await fixture.request('read-audio-blob', { url, messageId: 'message-other' }, 'read-cross-message');

  assert.equal(response.ok, false);
  assert.match(response.error, /已绑定到另一条消息/);
});

test('decodeAudioData capture associates direct voice playback bytes with the clicked message', async () => {
  const fixture = bridgeFixture();
  const ogg14s = [0x4f, 0x67, 0x67, 0x53, 14, 14, 14];
  const ogg5s = [0x4f, 0x67, 0x67, 0x53, 5, 5];

  fixture.clickVoice('message-14s');
  await fixture.decodeVoice(ogg14s);
  fixture.clickVoice('message-5s');
  await fixture.decodeVoice(ogg5s);

  const first = await fixture.request('read-audio-blob', { messageId: 'message-14s' }, 'read-decoded-14s');
  const second = await fixture.request('read-audio-blob', { messageId: 'message-5s' }, 'read-decoded-5s');
  assert.equal(first.ok, true, first.error);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual([...Buffer.from(first.result.base64, 'base64')], ogg14s);
  assert.deepEqual([...Buffer.from(second.result.base64, 'base64')], ogg5s);
  assert.equal(first.result.mimeType, 'audio/ogg');
  assert.equal(second.result.mimeType, 'audio/ogg');
});

test('WhatsApp media responses capture direct voice files under the selected message ID', async () => {
  const fixture = bridgeFixture();
  const firstBytes = [0x4f, 0x67, 0x67, 0x53, 14, 1, 4];
  const secondBytes = [0x4f, 0x67, 0x67, 0x53, 5, 2];

  fixture.clickVoice('message-14s');
  await fixture.fetchVoice(firstBytes);
  await new Promise(resolve => setImmediate(resolve));
  fixture.clickVoice('message-5s');
  await fixture.fetchVoice(secondBytes);
  await new Promise(resolve => setImmediate(resolve));

  const first = await fixture.request('read-audio-blob', { messageId: 'message-14s' }, 'read-fetch-14s');
  const second = await fixture.request('read-audio-blob', { messageId: 'message-5s' }, 'read-fetch-5s');
  assert.equal(first.ok, true, first.error);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual([...Buffer.from(first.result.base64, 'base64')], firstBytes);
  assert.deepEqual([...Buffer.from(second.result.base64, 'base64')], secondBytes);
});

test('message-specific React mediaData Blob wins over a later unrelated captured audio file', async () => {
  const fixture = bridgeFixture();
  const blob14s = fixture.makeVoice([14, 14, 14, 14]);
  const blob5s = fixture.makeVoice([5, 5]);
  fixture.registerMessage('message-14s', { blob: blob14s, duration: 14, mimetype: 'audio/ogg' });
  fixture.registerMessage('message-5s', { blob: blob5s, duration: 5, mimetype: 'audio/ogg' });

  const unrelatedUrl = fixture.URL.createObjectURL(fixture.makeVoice([99, 99, 99]));
  const first = await fixture.request('read-audio-blob', { messageId: 'message-14s' }, 'read-media-14s');
  const second = await fixture.request('read-audio-blob', { messageId: 'message-5s' }, 'read-media-5s');
  assert.equal(first.ok, true, first.error);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual([...Buffer.from(first.result.base64, 'base64')], [14, 14, 14, 14]);
  assert.deepEqual([...Buffer.from(second.result.base64, 'base64')], [5, 5]);
  assert.equal(first.result.mimeType, 'audio/ogg');
  assert.equal(second.result.mimeType, 'audio/ogg');
  assert.equal(unrelatedUrl.includes('fixture-'), true);
});

test('voice result cache version invalidates results created with the unbound global audio source', () => {
  const entries = {
    'v2|local|message-14s': { value: 'old stale result' },
    'v3|local|message-14s': { value: 'stale result' },
  };
  const context = vm.createContext({
    STORAGE: { voiceResults: 'voice-results' },
    remoteSync: { enabled: false },
    currentConversation: () => ({ key: 'chat-a' }),
    messageId: () => 'message-14s',
    readJson: () => entries,
  });
  vm.runInContext(`${functionSource(contentSource, 'voiceResultStorageKey')}\n${functionSource(contentSource, 'readVoiceResult')}\n`, context);
  const root = { querySelector: () => null };
  assert.match(context.voiceResultStorageKey(root), /^v4\|/);
  assert.equal(context.readVoiceResult(root), '');
});

test('voice result cache keys remain unique for distinct WhatsApp message IDs', () => {
  let currentId = 'message-14s';
  const context = vm.createContext({
    remoteSync: { enabled: false },
    currentConversation: () => ({ key: 'chat-a' }),
    messageId: () => currentId,
  });
  vm.runInContext(functionSource(contentSource, 'voiceResultStorageKey'), context);
  const root = { querySelector: () => null };
  const first = context.voiceResultStorageKey(root);
  currentId = 'message-5s';
  const second = context.voiceResultStorageKey(root);
  assert.notEqual(first, second);
});
