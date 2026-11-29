import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionController } from '../extension/src/background/session-controller.js';
import { MSG, STATUS } from '../extension/src/shared/constants.js';

function createMemoryStorage(initial = {}) {
  let store = { ...initial };
  return {
    async get(keys) {
      const res = {};
      for (const k of keys) {
        if (k in store) res[k] = store[k];
      }
      return res;
    },
    async set(vals) {
      store = { ...store, ...vals };
    },
  };
}

function createHarness(overrides = {}) {
  const sentMessages = [];
  const tabMessages = [];
  let offscreenOpen = overrides.offscreenOpen ?? false;
  const storage =
    overrides.storage ||
    createMemoryStorage({
      apiKey: 'AIzaTestKey123456',
      originalVolume: 0,
      dubVolume: 100,
      ...(overrides.stored || {}),
    });
  const sessionStorage = overrides.sessionStorage || createMemoryStorage();

  const deps = {
    storage,
    sessionStorage,
    getTab: async (tabId) => overrides.tab ?? { id: tabId, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    getActiveTab: async () => overrides.tab ?? { id: 42, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    getMediaStreamId: async (tabId) => `stream-${tabId}`,
    getCapturedTabs: async () => overrides.capturedTabs ?? [],
    hasOffscreen: async () => offscreenOpen,
    ensureOffscreen: async () => {
      offscreenOpen = true;
    },
    closeOffscreen: async () => {
      offscreenOpen = false;
    },
    sendRuntimeMessage: async (msg) => {
      sentMessages.push(msg);
      if (overrides.onRuntimeMessage) {
        return overrides.onRuntimeMessage(msg);
      }
      return undefined;
    },
    sendTabMessage: async (tabId, msg) => {
      tabMessages.push({ tabId, msg });
    },
  };

  return {
    controller: createSessionController(deps),
    deps,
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

test('restarted service worker restores active state from sessionStorage and stops dubbing cleanly', async () => {
  const sessionStorage = createMemoryStorage();
  const storage = createMemoryStorage({
    apiKey: 'AIzaTestKey123456',
    originalVolume: 0,
    dubVolume: 100,
  });

  const firstRun = createHarness({ storage, sessionStorage });
  await firstRun.controller.startForTab({ tabId: 42, streamId: 's-42' });
  await firstRun.controller.handleOffscreenStatus({ status: STATUS.ACTIVE });

  // Simulate Chrome MV3 terminating and respawning the service worker while offscreen keeps running.
  const secondRun = createHarness({
    storage,
    sessionStorage,
    offscreenOpen: true,
  });
  const synced = await secondRun.controller.getSyncedState();
  assert.equal(synced.status, STATUS.ACTIVE);
  assert.equal(synced.tabId, 42);

  const stopRes = await secondRun.controller.stop();
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.state.status, STATUS.IDLE);
  assert.equal(secondRun.isOffscreenOpen(), false);
  assert.ok(secondRun.sentMessages.some((m) => m.type === MSG.OFFSCREEN_STOP));
});

test('getSyncedState recovers state from live offscreen when sessionStorage is empty and heals if offscreen vanished', async () => {
  const recovered = createHarness({
    offscreenOpen: true,
    onRuntimeMessage: async (msg) => {
      if (msg.type === MSG.OFFSCREEN_GET_STATUS) {
        return { status: STATUS.ACTIVE, tabId: 42, error: null };
      }
      return undefined;
    },
  });
  const recState = await recovered.controller.getSyncedState();
  assert.equal(recState.status, STATUS.ACTIVE);
  assert.equal(recState.tabId, 42);

  const staleSession = createMemoryStorage({
    sessionState: { status: STATUS.ACTIVE, tabId: 42, error: null },
  });
  const vanished = createHarness({
    sessionStorage: staleSession,
    offscreenOpen: false,
  });
  const healed = await vanished.controller.getSyncedState();
  assert.equal(healed.status, STATUS.IDLE);
  assert.equal(healed.tabId, null);
});

test('getSyncedState treats live Chrome tabCapture or open offscreen as active even if offscreen status query fails', async () => {
  const fromCapturedTabs = createHarness({
    offscreenOpen: true,
    capturedTabs: [{ tabId: 42, status: 'active' }],
    onRuntimeMessage: async (msg) => {
      if (msg.type === MSG.OFFSCREEN_GET_STATUS) {
        throw new Error('no receiver');
      }
      return undefined;
    },
  });

  const synced = await fromCapturedTabs.controller.getSyncedState();
  assert.equal(synced.status, STATUS.ACTIVE);
  assert.equal(synced.tabId, 42);

  await fromCapturedTabs.controller.stop();
  assert.equal(fromCapturedTabs.isOffscreenOpen(), false);
  assert.ok(
    fromCapturedTabs.tabMessages.some(
      (entry) => entry.tabId === 42 && entry.msg.status === STATUS.IDLE,
    ),
  );
});

test('concurrent getSyncedState calls wait for single hydration promise without returning idle', async () => {
  let resolveGet;
  const slowSessionStorage = {
    get() {
      return new Promise((resolve) => {
        resolveGet = () =>
          resolve({ sessionState: { status: STATUS.ACTIVE, tabId: 77, error: null } });
      });
    },
    async set() {},
  };

  const h = createHarness({
    sessionStorage: slowSessionStorage,
    offscreenOpen: true,
  });

  let p2Settled = false;
  const p1 = h.controller.getSyncedState();
  const p2 = h.controller.getSyncedState().then((res) => {
    p2Settled = true;
    return res;
  });
  await Promise.resolve();
  assert.equal(p2Settled, false);
  resolveGet();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, STATUS.ACTIVE);
  assert.equal(r2.status, STATUS.ACTIVE);
  assert.equal(r2.tabId, 77);
});

test('getStateForTab hides an ERROR left without a tab from every other YouTube tab, popup still sees it', async () => {
  const h = createHarness();
  await h.controller.startForTab({ tabId: 42, streamId: 's-42' });
  await h.controller.handleOffscreenStatus({ status: STATUS.ERROR, error: 'Bağlantı kesildi.' });

  // Background state keeps the error (popup has no sender.tab and reads getSyncedState).
  const popupView = await h.controller.getSyncedState();
  assert.equal(popupView.status, STATUS.ERROR);
  assert.equal(popupView.tabId, null);

  // A freshly loaded / reloaded YouTube tab must not inherit the orphaned error.
  const otherTab = await h.controller.getStateForTab(7);
  assert.deepEqual(otherTab, { status: STATUS.IDLE, tabId: null, error: null });
  const sameTabAfterReload = await h.controller.getStateForTab(42);
  assert.deepEqual(sameTabAfterReload, { status: STATUS.IDLE, tabId: null, error: null });
});

test('getStateForTab returns the real state only to the tab that owns the session', async () => {
  const h = createHarness();
  await h.controller.startForTab({ tabId: 42, streamId: 's-42' });
  await h.controller.handleOffscreenStatus({ status: STATUS.ACTIVE });

  const owner = await h.controller.getStateForTab(42);
  assert.equal(owner.status, STATUS.ACTIVE);
  assert.equal(owner.tabId, 42);

  const stranger = await h.controller.getStateForTab(43);
  assert.deepEqual(stranger, { status: STATUS.IDLE, tabId: null, error: null });
});

const RUNNING = new Set([STATUS.CONNECTING, STATUS.ACTIVE, STATUS.RECONNECTING]);

test('startForTab treats an OFFSCREEN_START { ok:false } reply as failure: no CONNECTING badge, session cleaned up', async () => {
  const sessionStorage = createMemoryStorage();
  const h = createHarness({
    sessionStorage,
    onRuntimeMessage: async (msg) =>
      msg.type === MSG.OFFSCREEN_START ? { ok: false, error: 'Permission denied' } : undefined,
  });

  const res = await h.controller.startForTab({ tabId: 42, streamId: 's-42' });
  assert.equal(res.ok, false);
  assert.match(res.error, /Ses yakalama başlatılamadı/);
  assert.equal(RUNNING.has(res.state.status), false);
  assert.equal(res.state.tabId, null);
  assert.equal(h.isOffscreenOpen(), false);
  assert.equal(
    h.tabMessages.some((m) => m.msg.status === STATUS.CONNECTING),
    false,
    'must not announce CONNECTING after a failed start',
  );
  assert.equal(h.tabMessages.at(-1).tabId, 42);
  assert.equal(h.tabMessages.at(-1).msg.status, STATUS.ERROR);

  const { sessionState } = await sessionStorage.get(['sessionState']);
  assert.equal(RUNNING.has(sessionState.status), false);
  assert.equal(sessionState.tabId, null);

  // A late ERROR status from offscreen keeps the session stopped.
  await h.controller.handleOffscreenStatus({ status: STATUS.ERROR, error: 'Ses yakalama başlatılamadı: Permission denied' });
  assert.equal(RUNNING.has(h.controller.getState().status), false);
  assert.equal(h.controller.getState().tabId, null);
});

test('startForTab stays consistent when offscreen ERROR status arrives before the { ok:false } reply', async () => {
  let h;
  h = createHarness({
    onRuntimeMessage: async (msg) => {
      if (msg.type !== MSG.OFFSCREEN_START) return undefined;
      await h.controller.handleOffscreenStatus({
        status: STATUS.ERROR,
        error: 'Ses yakalama başlatılamadı: Permission denied',
      });
      return { ok: false, error: 'Permission denied' };
    },
  });

  const res = await h.controller.startForTab({ tabId: 42, streamId: 's-42' });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'Ses yakalama başlatılamadı: Permission denied');
  const state = h.controller.getState();
  assert.equal(state.status, STATUS.ERROR);
  assert.equal(state.tabId, null);
  assert.equal(h.isOffscreenOpen(), false);
  assert.equal(h.tabMessages.some((m) => m.msg.status === STATUS.CONNECTING), false);
  assert.equal(h.tabMessages.at(-1).msg.status, STATUS.ERROR);
});
