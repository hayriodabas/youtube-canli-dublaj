import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionController } from '../extension/src/background/session-controller.js';
import { MSG, STATUS } from '../extension/src/shared/constants.js';

function createHarness(overrides = {}) {
  const sentMessages = [];
  const tabMessages = [];
  let offscreenOpen = false;
  let stored = {
    apiKey: 'AIzaTestKey123456',
    originalVolume: 0,
    dubVolume: 100,
    ...(overrides.stored || {}),
  };

  const deps = {
    storage: {
      async get(keys) {
        const res = {};
        for (const k of keys) {
          if (k in stored) res[k] = stored[k];
        }
        return res;
      },
      async set(vals) {
        stored = { ...stored, ...vals };
      },
    },
    getTab: async (tabId) => overrides.tab ?? { id: tabId, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    getActiveTab: async () => overrides.tab ?? { id: 42, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    getMediaStreamId: async (tabId) => `stream-${tabId}`,
    ensureOffscreen: async () => {
      offscreenOpen = true;
    },
    closeOffscreen: async () => {
      offscreenOpen = false;
    },
    sendRuntimeMessage: async (msg) => {
      sentMessages.push(msg);
    },
    sendTabMessage: async (tabId, msg) => {
      tabMessages.push({ tabId, msg });
    },
  };

  return {
    controller: createSessionController(deps),
    sentMessages,
    tabMessages,
    isOffscreenOpen: () => offscreenOpen,
  };
}

test('startForTab rejects missing API key and non-YouTube tabs with Turkish errors', async () => {
  const noKey = createHarness({ stored: { apiKey: '' } });
  const res1 = await noKey.controller.startForTab({ tabId: 10 });
  assert.equal(res1.ok, false);
  assert.match(res1.error, /API anahtarı/i);

  const nonYt = createHarness({ tab: { id: 10, url: 'https://example.com' } });
  const res2 = await nonYt.controller.startForTab({ tabId: 10 });
  assert.equal(res2.ok, false);
  assert.match(res2.error, /YouTube/i);
});

test('startForTab acquires streamId, opens offscreen, broadcasts badge, and transitions on status', async () => {
  const h = createHarness();
  const res = await h.controller.startForTab({ tabId: 42, streamId: 'popup-stream-42' });

  assert.equal(res.ok, true);
  assert.equal(h.isOffscreenOpen(), true);
  assert.equal(h.controller.getState().status, STATUS.CONNECTING);
  assert.equal(h.sentMessages[0].type, MSG.OFFSCREEN_START);
  assert.equal(h.sentMessages[0].streamId, 'popup-stream-42');
  assert.equal(h.tabMessages[0].msg.type, MSG.BADGE_STATUS);
  assert.equal(h.tabMessages[0].msg.status, STATUS.CONNECTING);

  await h.controller.handleOffscreenStatus({ status: STATUS.ACTIVE });
  assert.equal(h.controller.getState().status, STATUS.ACTIVE);
  assert.equal(h.tabMessages.at(-1).msg.status, STATUS.ACTIVE);
});

test('toggleForTab stops active session, closes offscreen, and notifies badge', async () => {
  const h = createHarness();
  await h.controller.toggleForTab();
  assert.equal(h.controller.getState().tabId, 42);

  await h.controller.toggleForTab();
  assert.equal(h.controller.getState().status, STATUS.IDLE);
  assert.equal(h.controller.getState().tabId, null);
  assert.equal(h.isOffscreenOpen(), false);
  assert.ok(h.sentMessages.some((m) => m.type === MSG.OFFSCREEN_STOP));
  assert.equal(h.tabMessages.at(-1).msg.status, STATUS.IDLE);
});

test('handleTabRemoved stops session only when tracked tab closes', async () => {
  const h = createHarness();
  await h.controller.startForTab({ tabId: 42 });

  await h.controller.handleTabRemoved(99);
  assert.equal(h.controller.getState().tabId, 42);

  await h.controller.handleTabRemoved(42);
  assert.equal(h.controller.getState().status, STATUS.IDLE);
});

test('updateVolumes saves settings and forwards live levels when session is active', async () => {
  const h = createHarness();
  await h.controller.startForTab({ tabId: 42 });

  const updated = await h.controller.updateVolumes({ originalVolume: 15, dubVolume: 135 });
  assert.equal(updated.originalVolume, 15);
  assert.equal(updated.dubVolume, 135);
  assert.ok(
    h.sentMessages.some(
      (m) => m.type === MSG.OFFSCREEN_VOLUMES && m.originalVolume === 15 && m.dubVolume === 135,
    ),
  );
});
