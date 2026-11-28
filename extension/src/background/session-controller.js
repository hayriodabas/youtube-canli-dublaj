import { MSG, STATUS } from '../shared/constants.js';
import { isYouTubeUrl, loadSettings, saveSettings, validateApiKey } from '../shared/settings.js';

/** Coordinates tab capture, offscreen audio lifecycle, and badge updates. */
export function createSessionController({
  storage,
  getTab,
  getActiveTab,
  getMediaStreamId,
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

  function getState() {
    return { ...state };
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
      await sendRuntimeMessage({ type: MSG.STATE_CHANGED, state: getState() });
    } catch {
      // Popup may not be open.
    }
  }

  async function stop() {
    const previousTabId = state.tabId;
    try {
      await sendRuntimeMessage({ type: MSG.OFFSCREEN_STOP });
    } catch {
      // Offscreen document may already be closed.
    }
    await closeOffscreen();
    state.status = STATUS.IDLE;
    state.tabId = null;
    state.error = null;
    await notifyBadge(previousTabId, STATUS.IDLE, null);
    await notifyRuntimeState();
    return { ok: true, state: getState() };
  }

  async function startForTab({ tabId = null, streamId = null } = {}) {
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

    if (state.tabId !== null) {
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

    try {
      await sendRuntimeMessage({
        type: MSG.OFFSCREEN_START,
        streamId: resolvedStreamId,
        tabId: tab.id,
        settings,
      });
    } catch (err) {
      state.status = STATUS.IDLE;
      state.tabId = null;
      await closeOffscreen();
      return { ok: false, error: err?.message || 'Ses işleyici başlatılamadı.', state: getState() };
    }

    await notifyBadge(tab.id, STATUS.CONNECTING, null);
    await notifyRuntimeState();

    return { ok: true, state: getState() };
  }

  async function toggleForTab({ tabId = null, streamId = null } = {}) {
    const isRunning =
      state.status === STATUS.CONNECTING ||
      state.status === STATUS.ACTIVE ||
      state.status === STATUS.RECONNECTING;

    if (isRunning) {
      return stop();
    }
    return startForTab({ tabId, streamId });
  }

  async function handleOffscreenStatus({ status, error = null }) {
    const currentTabId = state.tabId;
    state.status = status;
    state.error = error;

    await notifyBadge(currentTabId, status, error);
    if (status === STATUS.ERROR || status === STATUS.IDLE) {
      state.tabId = null;
      await closeOffscreen();
    }
    await notifyRuntimeState();
    return getState();
  }

  async function handleTabRemoved(closedTabId) {
    if (state.tabId === closedTabId) {
      return stop();
    }
    return { ok: true, state: getState() };
  }

  async function updateVolumes(partial) {
    const next = await saveSettings(storage, partial);
    if (state.tabId !== null && state.status !== STATUS.IDLE) {
      try {
        await sendRuntimeMessage({
          type: MSG.OFFSCREEN_VOLUMES,
          originalVolume: next.originalVolume,
          dubVolume: next.dubVolume,
        });
      } catch {
        // Offscreen document may be closing.
      }
    }
    return next;
  }

  return {
    getState,
    startForTab,
    stop,
    toggleForTab,
    handleOffscreenStatus,
    handleTabRemoved,
    updateVolumes,
  };
}
