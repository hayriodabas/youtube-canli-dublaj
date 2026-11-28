import test from 'node:test';
import assert from 'node:assert/strict';
import { createPopupController } from '../extension/src/popup/popup-controller.js';
import { MSG, STATUS } from '../extension/src/shared/constants.js';

test('popup-controller loads settings, validates API key, applies presets, and toggles dubbing', async () => {
  const sent = [];
  let store = { apiKey: '', originalVolume: 0, dubVolume: 100 };
  let activeTab = { id: 7, url: 'https://www.youtube.com/watch?v=abc' };

  const controller = createPopupController({
    storage: {
      async get(keys) {
        const res = {};
        for (const k of keys) res[k] = store[k];
        return res;
      },
      async set(vals) {
        store = { ...store, ...vals };
      },
    },
    getActiveTab: async () => activeTab,
    getMediaStreamId: async (tabId) => `stream-${tabId}`,
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.GET_STATE) {
        return { status: STATUS.IDLE, tabId: null, error: null };
      }
      return { ok: true, status: STATUS.CONNECTING };
    },
  });

  const init = await controller.init();
  assert.equal(init.isYouTubeTab, true);
  assert.equal(init.statusLabel, 'Hazır');

  // Reject empty key
  const badSave = await controller.saveApiKey('   ');
  assert.equal(badSave.ok, false);
  assert.match(badSave.error, /API anahtarı/i);

  // Save valid key
  const goodSave = await controller.saveApiKey('AIzaValidKey123456');
  assert.equal(goodSave.ok, true);
  assert.equal(store.apiKey, 'AIzaValidKey123456');

  // Volume presets
  await controller.applyOriginalPreset(15);
  assert.equal(store.originalVolume, 15);
  assert.equal(sent.at(-1).type, MSG.UPDATE_VOLUMES);
  assert.equal(sent.at(-1).originalVolume, 15);

  // Start dubbing
  const toggleRes = await controller.toggleDubbing();
  assert.equal(toggleRes.ok, true);
  assert.equal(sent.at(-1).type, MSG.START_DUBBING);
  assert.equal(sent.at(-1).streamId, 'stream-7');
});

test('popup-controller detects active capture via Chrome tabCapture/offscreen even if GET_STATE returns idle', async () => {
  const sent = [];
  const store = { apiKey: 'AIzaValidKey123456', originalVolume: 0, dubVolume: 100 };

  const controller = createPopupController({
    storage: {
      async get(keys) {
        const res = {};
        for (const k of keys) res[k] = store[k];
        return res;
      },
      async set() {},
    },
    getActiveTab: async () => ({ id: 7, url: 'https://www.youtube.com/watch?v=abc' }),
    getMediaStreamId: async () => 'stream-7',
    getCapturedTabs: async () => [{ tabId: 7, status: 'active' }],
    hasOffscreen: async () => true,
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.GET_STATE) {
        return { status: STATUS.IDLE, tabId: null, error: null };
      }
      if (msg.type === MSG.STOP_DUBBING) {
        return { ok: true, state: { status: STATUS.IDLE, tabId: null, error: null } };
      }
      return { ok: true };
    },
  });

  const snap = await controller.init();
  assert.equal(snap.running, true);
  assert.equal(snap.statusLabel, 'Canlı Dublaj Açık');

  const stopRes = await controller.toggleDubbing();
  assert.equal(stopRes.ok, true);
  assert.equal(sent.at(-1).type, MSG.STOP_DUBBING);
  assert.equal(stopRes.snapshot.running, false);
});

test('popup-controller recovers from active stream capture error by exposing stop state', async () => {
  const store = { apiKey: 'AIzaValidKey123456', originalVolume: 0, dubVolume: 100 };
  const sent = [];

  const controller = createPopupController({
    storage: {
      async get(keys) {
        const res = {};
        for (const k of keys) res[k] = store[k];
        return res;
      },
      async set() {},
    },
    getActiveTab: async () => ({ id: 7, url: 'https://www.youtube.com/watch?v=abc' }),
    getMediaStreamId: async () => {
      throw new Error('Cannot capture a tab with an active stream.');
    },
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG.GET_STATE) {
        return { status: STATUS.IDLE, tabId: null, error: null };
      }
      if (msg.type === MSG.STOP_DUBBING) {
        return { ok: true, state: { status: STATUS.IDLE, tabId: null, error: null } };
      }
      return { ok: true };
    },
  });

  await controller.init();
  const res = await controller.toggleDubbing();
  assert.equal(res.snapshot.running, true);
  assert.match(res.error, /Aktif dublaj algılandı/i);
});
