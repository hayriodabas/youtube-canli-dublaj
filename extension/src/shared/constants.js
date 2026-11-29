export const GEMINI_CONFIG = Object.freeze({
  MODEL: 'models/gemini-3.5-live-translate-preview',
  WS_ENDPOINT:
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
  TARGET_LANGUAGE_CODE: 'tr',
  INPUT_SAMPLE_RATE: 16000,
  OUTPUT_SAMPLE_RATE: 24000,
});

export const STATUS = Object.freeze({
  IDLE: 'idle',
  CONNECTING: 'connecting',
  ACTIVE: 'active',
  RECONNECTING: 'reconnecting',
  ERROR: 'error',
});

export const TARGET = Object.freeze({
  BACKGROUND: 'background',
  OFFSCREEN: 'offscreen',
  POPUP: 'popup',
});

export const MSG = Object.freeze({
  START_DUBBING: 'START_DUBBING',
  STOP_DUBBING: 'STOP_DUBBING',
  TOGGLE_DUBBING: 'TOGGLE_DUBBING',
  GET_STATE: 'GET_STATE',
  UPDATE_VOLUMES: 'UPDATE_VOLUMES',
  OFFSCREEN_START: 'OFFSCREEN_START',
  OFFSCREEN_STOP: 'OFFSCREEN_STOP',
  OFFSCREEN_VOLUMES: 'OFFSCREEN_VOLUMES',
  OFFSCREEN_STATUS: 'OFFSCREEN_STATUS',
  OFFSCREEN_GET_STATUS: 'OFFSCREEN_GET_STATUS',
  BADGE_STATUS: 'BADGE_STATUS',
  STATE_CHANGED: 'STATE_CHANGED',
});

export const DEFAULT_SETTINGS = Object.freeze({
  apiKey: '',
  originalVolume: 0,
  dubVolume: 100,
  speechIsolation: true,
});

export const STORAGE_KEYS = ['apiKey', 'originalVolume', 'dubVolume', 'speechIsolation'];

/** Auto-stop when the captured tab stays silent, so a forgotten session does not keep billing. */
export const SILENCE_AUTO_STOP = Object.freeze({
  TIMEOUT_MS: 10 * 60 * 1000,
  CHECK_INTERVAL_MS: 15 * 1000,
  // Peak |sample| (Int16) below this counts as silence: digital silence and noise-gated residue
  // (~0.002 full scale, about -54 dBFS).
  PEAK_THRESHOLD: 64,
});
