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
