import { MSG, STATUS } from '../shared/constants.js';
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
  getActiveTab,
  getMediaStreamId,
  sendMessage,
}) {
  let settings = null;
  let state = { status: STATUS.IDLE, tabId: null, error: null };
  let activeTab = null;

  async function init() {
    settings = await loadSettings(storage);
    activeTab = await getActiveTab();
    const remoteState = await sendMessage({ type: MSG.GET_STATE });
    if (remoteState) {
      state = remoteState;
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
      type: MSG.UPDATE_VOLUMES,
      originalVolume: settings.originalVolume,
      dubVolume: settings.dubVolume,
    });
    return { ok: true, settings: { ...settings } };
  }

  async function applyOriginalPreset(volume) {
    return updateVolumes({ originalVolume: volume });
  }

  async function toggleDubbing() {
    if (isSessionRunning(state.status)) {
      const res = await sendMessage({ type: MSG.STOP_DUBBING });
      if (res?.state) state = res.state;
      return { ok: Boolean(res?.ok), error: res?.error || null, snapshot: getSnapshot() };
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

    const streamId = await getMediaStreamId(tab.id);
    const res = await sendMessage({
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
