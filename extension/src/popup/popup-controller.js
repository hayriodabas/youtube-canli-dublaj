import { MSG, STATUS, TARGET } from '../shared/constants.js';
import {
  isYouTubeUrl,
  loadSettings,
  saveSettings,
  validateApiKey,
} from '../shared/settings.js';

const STATUS_LABELS = {
  [STATUS.IDLE]: 'Hazır',
  [STATUS.CONNECTING]: 'Bağlanıyor...',
  [STATUS.ACTIVE]: 'Canlı Dublaj Açık',
  [STATUS.RECONNECTING]: 'Yeniden Bağlanıyor...',
  [STATUS.ERROR]: 'Hata',
};

export function formatStatusLabel(status) {
  return STATUS_LABELS[status] || STATUS_LABELS[STATUS.IDLE];
}

export function isSessionRunning(status) {
  return (
    status === STATUS.CONNECTING ||
    status === STATUS.ACTIVE ||
    status === STATUS.RECONNECTING
  );
}

/** Coordinates popup state, settings persistence, presets, and dubbing toggle. */
export function createPopupController({
  storage,
  sessionStorage = null,
  getActiveTab,
  getMediaStreamId,
  getCapturedTabs = async () => [],
  hasOffscreen = async () => false,
  forceCloseOffscreen = async () => {},
  sendMessage,
}) {
  let settings = null;
  let state = { status: STATUS.IDLE, tabId: null, error: null };
  let activeTab = null;

  async function detectGroundTruthRunning() {
    const [capturedTabs, offscreenOpen, storedSession] = await Promise.all([
      getCapturedTabs().catch(() => []),
      hasOffscreen().catch(() => false),
      sessionStorage ? sessionStorage.get(['sessionState']).catch(() => null) : Promise.resolve(null),
    ]);

    const activeCapture = Array.isArray(capturedTabs)
      ? capturedTabs.find((t) => t && (t.status === 'active' || t.status === 'pending'))
      : null;
    const savedState = storedSession?.sessionState;

    if (activeCapture || offscreenOpen) {
      return {
        status: isSessionRunning(savedState?.status) ? savedState.status : STATUS.ACTIVE,
        tabId: activeCapture?.tabId ?? savedState?.tabId ?? activeTab?.id ?? null,
        error: null,
      };
    }
    return null;
  }

  async function init() {
    settings = await loadSettings(storage);
    activeTab = await getActiveTab();
    let remoteState = null;
    try {
      remoteState = await sendMessage({ target: TARGET.BACKGROUND, type: MSG.GET_STATE });
    } catch {
      remoteState = null;
    }

    if (remoteState && isSessionRunning(remoteState.status)) {
      state = remoteState;
    } else {
      const truth = await detectGroundTruthRunning();
      if (truth) {
        state = truth;
      } else if (remoteState) {
        state = remoteState;
      }
    }
    return getSnapshot();
  }

  function getSnapshot() {
    return {
      settings: { ...settings },
      state: { ...state },
      isYouTubeTab: isYouTubeUrl(activeTab?.url),
      running: isSessionRunning(state.status),
      statusLabel: formatStatusLabel(state.status),
    };
  }

  async function saveApiKey(rawKey) {
    const check = validateApiKey(rawKey);
    if (!check.valid) {
      return { ok: false, error: check.reason };
    }
    settings = await saveSettings(storage, { apiKey: check.key });
    return { ok: true, settings: { ...settings } };
  }

  async function updateVolumes(partial) {
    settings = await saveSettings(storage, partial);
    await sendMessage({
      target: TARGET.BACKGROUND,
      type: MSG.UPDATE_VOLUMES,
      originalVolume: settings.originalVolume,
      dubVolume: settings.dubVolume,
      speechIsolation: settings.speechIsolation,
    });
    return { ok: true, settings: { ...settings } };
  }

  async function applyOriginalPreset(volume) {
    return updateVolumes({ originalVolume: volume });
  }

  async function toggleDubbing() {
    if (isSessionRunning(state.status)) {
      try {
        const res = await sendMessage({ target: TARGET.BACKGROUND, type: MSG.STOP_DUBBING });
        if (res?.state) {
          state = res.state;
        } else {
          state = { status: STATUS.IDLE, tabId: null, error: null };
        }
        return { ok: res?.ok !== false, error: res?.error || null, snapshot: getSnapshot() };
      } catch {
        await forceCloseOffscreen().catch(() => {});
        state = { status: STATUS.IDLE, tabId: null, error: null };
        return { ok: true, error: null, snapshot: getSnapshot() };
      }
    }

    const tab = activeTab || (await getActiveTab());
    activeTab = tab;
    if (!tab || !isYouTubeUrl(tab.url)) {
      return {
        ok: false,
        error: 'Lütfen bir YouTube video sekmesi açıkken başlatın.',
        snapshot: getSnapshot(),
      };
    }

    const keyCheck = validateApiKey(settings?.apiKey);
    if (!keyCheck.valid) {
      return { ok: false, error: keyCheck.reason, snapshot: getSnapshot() };
    }

    let streamId;
    try {
      streamId = await getMediaStreamId(tab.id);
    } catch (err) {
      if (/active stream/i.test(err?.message || '')) {
        state = { status: STATUS.ACTIVE, tabId: tab.id, error: null };
        return {
          ok: false,
          error: 'Aktif dublaj algılandı. Kapatmak için "Dublajı Durdur" düğmesine basın.',
          snapshot: getSnapshot(),
        };
      }
      throw err;
    }

    const res = await sendMessage({
      target: TARGET.BACKGROUND,
      type: MSG.START_DUBBING,
      tabId: tab.id,
      streamId,
    });
    if (res?.state) state = res.state;
    return { ok: Boolean(res?.ok), error: res?.error || null, snapshot: getSnapshot() };
  }

  function applyExternalState(nextState) {
    if (nextState) {
      state = { ...nextState };
    }
    return getSnapshot();
  }

  return {
    init,
    getSnapshot,
    saveApiKey,
    updateVolumes,
    applyOriginalPreset,
    toggleDubbing,
    applyExternalState,
  };
}
