import { int16ToBase64 } from '../audio/pcm-codec.js';
import { GEMINI_CONFIG, STATUS } from '../shared/constants.js';

/** Build the initial WebSocket setup frame for Gemini Live Translate. */
export function buildSetupMessage({
  targetLanguageCode = GEMINI_CONFIG.TARGET_LANGUAGE_CODE,
  echoTargetLanguage = false,
  resumptionHandle = null,
} = {}) {
  return {
    setup: {
      model: GEMINI_CONFIG.MODEL,
      generationConfig: {
        responseModalities: ['AUDIO'],
        translationConfig: {
          targetLanguageCode,
          echoTargetLanguage,
        },
      },
      contextWindowCompression: {
        slidingWindow: {},
      },
      sessionResumption: resumptionHandle ? { handle: resumptionHandle } : {},
    },
  };
}

/** Build a realtimeInput.audio WebSocket frame for raw PCM streaming. */
export function buildAudioInputMessage(base64Pcm, sampleRate = GEMINI_CONFIG.INPUT_SAMPLE_RATE) {
  return {
    realtimeInput: {
      audio: {
        mimeType: `audio/pcm;rate=${sampleRate}`,
        data: base64Pcm,
      },
    },
  };
}

/** Parse a decoded JSON server event from the Gemini Live WebSocket. */
export function parseServerMessage(rawJson) {
  const msg = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  const parts = msg?.serverContent?.modelTurn?.parts || [];
  const audioChunks = [];

  for (const part of parts) {
    if (part?.inlineData?.data && String(part.inlineData.mimeType || '').startsWith('audio/')) {
      audioChunks.push({
        mimeType: part.inlineData.mimeType,
        data: part.inlineData.data,
      });
    }
  }

  return {
    setupComplete: Boolean(msg?.setupComplete),
    audioChunks,
    interrupted: Boolean(msg?.serverContent?.interrupted),
    resumptionHandle: msg?.sessionResumptionUpdate?.resumable
      ? msg.sessionResumptionUpdate.newHandle || null
      : null,
    goAwayTimeLeft: msg?.goAway?.timeLeft ?? null,
  };
}

async function decodeSocketPayload(data) {
  if (typeof data === 'string') {
    return data;
  }
  if (data && typeof data.text === 'function') {
    return data.text();
  }
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(data);
  }
  return String(data);
}

function isFatalAuthClose(code, reason) {
  if (code === 1008 || code === 4001 || code === 4003) {
    return true;
  }
  return /api key|permission|unauthorized|invalid.*key|unauthenticated/i.test(reason || '');
}

/** Manages a persistent Gemini 3.5 Live Translate WebSocket session with resumption. */
export class GeminiLiveTranslateClient {
  constructor({
    apiKey,
    wsFactory = (url) => new WebSocket(url),
    targetLanguageCode = GEMINI_CONFIG.TARGET_LANGUAGE_CODE,
    maxReconnectAttempts = 3,
    reconnectDelayMs = 800,
    onStatus = () => {},
    onAudio = () => {},
    onInterrupted = () => {},
    onError = () => {},
  }) {
    this._apiKey = apiKey;
    this._wsFactory = wsFactory;
    this._targetLanguageCode = targetLanguageCode;
    this._maxReconnectAttempts = maxReconnectAttempts;
    this._reconnectDelayMs = reconnectDelayMs;
    this._onStatus = onStatus;
    this._onAudio = onAudio;
    this._onInterrupted = onInterrupted;
    this._onError = onError;

    this._ws = null;
    this._setupReady = false;
    this._manualClose = false;
    this._resumptionHandle = null;
    this._reconnectAttempts = 0;
    this._reconnectTimer = null;
    this._replacingSocket = false;
    this._messageQueue = Promise.resolve();
  }

  connect() {
    this._manualClose = false;
    this._clearReconnectTimer();
    this._openSocket(this._reconnectAttempts > 0 || Boolean(this._resumptionHandle));
  }

  _openSocket(isReconnect) {
    this._setupReady = false;
    this._onStatus(isReconnect ? STATUS.RECONNECTING : STATUS.CONNECTING);

    const url = `${GEMINI_CONFIG.WS_ENDPOINT}?key=${encodeURIComponent(this._apiKey)}`;
    const ws = this._wsFactory(url);
    this._ws = ws;

    ws.onopen = () => {
      if (this._ws !== ws || this._manualClose) return;
      ws.send(
        JSON.stringify(
          buildSetupMessage({
            targetLanguageCode: this._targetLanguageCode,
            resumptionHandle: this._resumptionHandle,
          }),
        ),
      );
    };

    ws.onmessage = (event) => {
      this._messageQueue = this._messageQueue.then(async () => {
        if (this._ws !== ws || this._manualClose) return;
        try {
          const text = await decodeSocketPayload(event.data);
          const parsed = parseServerMessage(text);

          if (parsed.resumptionHandle) {
            this._resumptionHandle = parsed.resumptionHandle;
          }
          if (parsed.setupComplete) {
            this._setupReady = true;
            this._reconnectAttempts = 0;
            this._onStatus(STATUS.ACTIVE);
          }
          if (parsed.interrupted) {
            this._onInterrupted();
          }
          for (const chunk of parsed.audioChunks) {
            this._onAudio(chunk);
          }
          if (parsed.goAwayTimeLeft !== null) {
            this._scheduleReconnect({ proactive: true });
          }
        } catch (err) {
          this._onError(`Gemini yanıtı işlenemedi: ${err.message}`);
        }
      });
      return this._messageQueue;
    };

    ws.onerror = () => {
      // Wait for onclose to classify fatal vs transient failure.
    };

    ws.onclose = (event) => {
      if (this._ws !== ws) return;
      this._setupReady = false;

      if (this._manualClose || this._replacingSocket) {
        return;
      }

      const code = event?.code ?? 1006;
      const reason = event?.reason ?? '';

      if (isFatalAuthClose(code, reason)) {
        this._onStatus(STATUS.ERROR);
        this._onError('Gemini API anahtarı geçersiz veya yetkisiz. Ayarlardan anahtarı kontrol edin.');
        return;
      }

      if (code === 1000 && !this._resumptionHandle) {
        this._onStatus(STATUS.IDLE);
        return;
      }

      this._scheduleReconnect({ proactive: false });
    };
  }

  _scheduleReconnect({ proactive }) {
    if (this._manualClose || this._reconnectTimer) return;
    if (!proactive && this._reconnectAttempts >= this._maxReconnectAttempts) {
      this._onStatus(STATUS.ERROR);
      this._onError('Gemini canlı çeviri bağlantısı kesildi.');
      return;
    }

    if (!proactive) {
      this._reconnectAttempts += 1;
    }

    const prevWs = this._ws;
    this._onStatus(STATUS.RECONNECTING);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._manualClose) return;
      if (prevWs && prevWs.readyState === 1) {
        this._replacingSocket = true;
        try {
          prevWs.close(1000, 'reconnecting');
        } finally {
          this._replacingSocket = false;
        }
      }
      this._openSocket(true);
    }, this._reconnectDelayMs);
  }

  sendPcmChunk(int16Array) {
    if (!this._ws || this._ws.readyState !== 1 || !this._setupReady) {
      return false;
    }
    const base64 = int16ToBase64(int16Array);
    this._ws.send(JSON.stringify(buildAudioInputMessage(base64, GEMINI_CONFIG.INPUT_SAMPLE_RATE)));
    return true;
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  disconnect() {
    this._manualClose = true;
    this._setupReady = false;
    this._clearReconnectTimer();
    const ws = this._ws;
    this._ws = null;
    if (ws && ws.readyState < 2) {
      ws.close(1000, 'user-stopped');
    }
    this._onStatus(STATUS.IDLE);
  }
}
