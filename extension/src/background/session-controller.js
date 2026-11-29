import { MSG, STATUS, TARGET } from '../shared/constants.js';
import { isYouTubeUrl, loadSettings, saveSettings, validateApiKey } from '../shared/settings.js';

const SESSION_STATE_KEY = 'sessionState';

function isRunningStatus(status) {
  return (
    status === STATUS.CONNECTING ||
    status === STATUS.ACTIVE ||
    status === STATUS.RECONNECTING
  );
}

/** Coordinates tab capture, offscreen audio lifecycle, and badge updates. */
export function createSessionController({
  storage,
  sessionStorage = null,
  getTab,
  getActiveTab,
  getMediaStreamId,
  getCapturedTabs = async () => [],
  hasOffscreen = async () => false,
  ensureOffscreen,
  closeOffscreen,
  sendRuntimeMessage,
  sendTabMessage,
}) {
  const state = {
    status: STATUS.IDLE,
    tabId: null,
    error: null,
  };
  let hydratePromise = null;

  function getState() {
    return { ...state };
  }

  async function persistState() {
    if (!sessionStorage) return;
    try {
      await sessionStorage.set({ [SESSION_STATE_KEY]: { ...state } });
    } catch {
      // Session storage may be unavailable in limited contexts.
    }
  }

  function hydrateFromStorage() {
    if (hydratePromise) {
      return hydratePromise;
    }
    if (!sessionStorage) {
      hydratePromise = Promise.resolve();
      return hydratePromise;
    }
    hydratePromise = (async () => {
      try {
        const data = await sessionStorage.get([SESSION_STATE_KEY]);
        const saved = data?.[SESSION_STATE_KEY];
        if (saved && typeof saved === 'object') {
          state.status = saved.status || STATUS.IDLE;
          state.tabId = saved.tabId ?? null;
          state.error = saved.error ?? null;
        }
      } catch {
        // Fall back to default state.
      }
    })();
    return hydratePromise;
  }

  async function getActiveCapturedTabs() {
    try {
      const tabs = await getCapturedTabs();
      return Array.isArray(tabs)
        ? tabs.filter((t) => t && (t.status === 'active' || t.status === 'pending'))
        : [];
    } catch {
      return [];
    }
  }

  async function notifyBadge(tabId, status, error = null) {
    if (!tabId) return;
    try {
      await sendTabMessage(tabId, { type: MSG.BADGE_STATUS, status, error });
    } catch {
      // Content script may not be mounted on transient navigation.
    }
  }

  async function notifyRuntimeState() {
    try {
      await sendRuntimeMessage({
        target: TARGET.POPUP,
        type: MSG.STATE_CHANGED,
        state: getState(),
      });
    } catch {
      // Popup may not be open.
    }
  }

  async function getSyncedState() {
    await hydrateFromStorage();
    const [offscreenOpen, activeCaptures] = await Promise.all([
      hasOffscreen().catch(() => false),
      getActiveCapturedTabs(),
    ]);
    const capturedTabId = activeCaptures[0]?.tabId ?? null;

    if (offscreenOpen || activeCaptures.length > 0) {
      if (!isRunningStatus(state.status)) {
        let recovered = false;
        if (offscreenOpen) {
          try {
            const live = await sendRuntimeMessage({
              target: TARGET.OFFSCREEN,
              type: MSG.OFFSCREEN_GET_STATUS,
            });
            if (live && isRunningStatus(live.status)) {
              state.status = live.status;
              state.tabId = live.tabId ?? state.tabId ?? capturedTabId;
              state.error = live.error ?? null;
              recovered = true;
            }
          } catch {
            // Fall through to ground-truth fallback below.
          }
        }
        if (!recovered) {
          state.status = STATUS.ACTIVE;
          state.tabId = state.tabId ?? capturedTabId;
          state.error = null;
        }
        await persistState();
      } else if (!state.tabId && capturedTabId) {
        state.tabId = capturedTabId;
        await persistState();
      }
    } else if (isRunningStatus(state.status)) {
      const previousTabId = state.tabId;
      state.status = STATUS.IDLE;
      state.tabId = null;
      state.error = null;
      await persistState();
      await notifyBadge(previousTabId, STATUS.IDLE, null);
    }

    return getState();
  }

  /**
   * State as seen by a content script in `tabId`: only the tab that owns the session gets the real
   * state; every other tab (and every tab once the session lost its tab, e.g. after ERROR) sees IDLE.
   */
  async function getStateForTab(tabId) {
    const synced = await getSyncedState();
    if (tabId != null && synced.tabId === tabId) {
      return synced;
    }
    return { status: STATUS.IDLE, tabId: null, error: null };
  }

  async function stop() {
    await hydrateFromStorage();
    const activeCaptures = await getActiveCapturedTabs();
    const tabsToClear = new Set();
    if (state.tabId !== null) tabsToClear.add(state.tabId);
    for (const cap of activeCaptures) {
      if (cap.tabId != null) tabsToClear.add(cap.tabId);
    }

    try {
      await Promise.race([
        sendRuntimeMessage({ target: TARGET.OFFSCREEN, type: MSG.OFFSCREEN_STOP }),
        new Promise((resolve) => setTimeout(resolve, 1200)),
      ]);
    } catch {
      // Offscreen document may already be closed.
    }
    await closeOffscreen();
    state.status = STATUS.IDLE;
    state.tabId = null;
    state.error = null;
    await persistState();
    for (const tid of tabsToClear) {
      await notifyBadge(tid, STATUS.IDLE, null);
    }
    await notifyRuntimeState();
    return { ok: true, state: getState() };
  }

  async function startForTab({ tabId = null, streamId = null } = {}) {
    await getSyncedState();
    const tab = tabId ? await getTab(tabId) : await getActiveTab();
    if (!tab || !isYouTubeUrl(tab.url)) {
      const error = 'Lütfen bir YouTube sekmesi açıkken dublajı başlatın.';
      return { ok: false, error, state: getState() };
    }

    const settings = await loadSettings(storage);
    const keyCheck = validateApiKey(settings.apiKey);
    if (!keyCheck.valid) {
      return { ok: false, error: keyCheck.reason, state: getState() };
    }

    if (state.tabId !== null || (await hasOffscreen())) {
      await stop();
    }

    const resolvedStreamId = streamId || (await getMediaStreamId(tab.id));
    if (!resolvedStreamId) {
      return { ok: false, error: 'Sekme sesi yakalanamadı.', state: getState() };
    }

    await ensureOffscreen();

    state.status = STATUS.CONNECTING;
    state.tabId = tab.id;
    state.error = null;
    await persistState();

    let startReply;
    try {
      startReply = await sendRuntimeMessage({
        target: TARGET.OFFSCREEN,
        type: MSG.OFFSCREEN_START,
        streamId: resolvedStreamId,
        tabId: tab.id,
        settings,
      });
    } catch (err) {
      state.status = STATUS.IDLE;
      state.tabId = null;
      await persistState();
      await closeOffscreen();
      return { ok: false, error: err?.message || 'Ses işleyici başlatılamadı.', state: getState() };
    }

    if (startReply && startReply.ok === false) {
      // Offscreen answered (did not throw) that capture failed. Its OFFSCREEN_STATUS ERROR may
      // already have been handled; keep that error, otherwise record our own. Never look running.
      const error =
        (state.status === STATUS.ERROR && state.error) ||
        (startReply.error
          ? `Ses yakalama başlatılamadı: ${startReply.error}`
          : 'Ses işleyici başlatılamadı.');
      state.status = STATUS.ERROR;
      state.tabId = null;
      state.error = error;
      await persistState();
      await closeOffscreen();
      await notifyBadge(tab.id, STATUS.ERROR, error);
      await notifyRuntimeState();
      return { ok: false, error, state: getState() };
    }

    await notifyBadge(tab.id, STATUS.CONNECTING, null);
    await notifyRuntimeState();

    return { ok: true, state: getState() };
  }

  async function toggleForTab({ tabId = null, streamId = null } = {}) {
    const synced = await getSyncedState();
    if (isRunningStatus(synced.status) || (await hasOffscreen())) {
      return stop();
    }
    return startForTab({ tabId, streamId });
  }

  async function handleOffscreenStatus({ status, error = null }) {
    await hydrateFromStorage();
    const currentTabId = state.tabId;
    state.status = status;
    state.error = error;

    await notifyBadge(currentTabId, status, error);
    if (status === STATUS.ERROR || status === STATUS.IDLE) {
      state.tabId = null;
      await closeOffscreen();
    }
    await persistState();
    await notifyRuntimeState();
    return getState();
  }

  async function handleTabRemoved(closedTabId) {
    await hydrateFromStorage();
    if (state.tabId === closedTabId) {
      return stop();
    }
    return { ok: true, state: getState() };
  }

  async function updateVolumes(partial) {
    await getSyncedState();
    const next = await saveSettings(storage, partial);
    if (state.tabId !== null && state.status !== STATUS.IDLE) {
      try {
        await sendRuntimeMessage({
          target: TARGET.OFFSCREEN,
          type: MSG.OFFSCREEN_VOLUMES,
          originalVolume: next.originalVolume,
          dubVolume: next.dubVolume,
          speechIsolation: next.speechIsolation,
        });
      } catch {
        // Offscreen document may be closing.
      }
    }
    return next;
  }

  return {
    getState,
    getSyncedState,
    getStateForTab,
    startForTab,
    stop,
    toggleForTab,
    handleOffscreenStatus,
    handleTabRemoved,
    updateVolumes,
  };
}
