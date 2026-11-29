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
    maxReconnectAttempts = 6,
    reconnectDelayMs = 800,
    maxReconnectDelayMs = 10000,
    maxQueuedSamples = GEMINI_CONFIG.INPUT_SAMPLE_RATE * 3,
    setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn = (id) => clearTimeout(id),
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
    this._maxReconnectDelayMs = maxReconnectDelayMs;
    this._maxQueuedSamples = maxQueuedSamples;
    this._setTimeout = setTimeoutFn;
    this._clearTimeout = clearTimeoutFn;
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
    // PCM captured while no socket is ready (first connect / reconnect), oldest first.
    this._pendingPcm = [];
    this._pendingSamples = 0;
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
    // A resumption attempt that dies before setupComplete most likely carried an expired or
    // rejected handle; that must not be mistaken for an invalid API key.
    const resumingWithHandle = Boolean(this._resumptionHandle);
    let setupCompleted = false;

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
            setupCompleted = true;
            this._setupReady = true;
            this._reconnectAttempts = 0;
            this._onStatus(STATUS.ACTIVE);
            this._flushPendingPcm();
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
          // A single bad frame is not fatal: skip it and keep the session alive.
          console.warn('Gemini yanıtı atlandı (işlenemedi):', err?.message || err);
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

      if (resumingWithHandle && !setupCompleted) {
        this._resumptionHandle = null;
        this._scheduleReconnect({ proactive: false });
        return;
      }

      if (isFatalAuthClose(code, reason)) {
        this._clearPendingPcm();
        this._onStatus(STATUS.ERROR);
        this._onError('Gemini API anahtarı geçersiz veya yetkisiz. Ayarlardan anahtarı kontrol edin.');
        return;
      }

      if (code === 1000 && !this._resumptionHandle) {
        this._clearPendingPcm();
        this._onStatus(STATUS.IDLE);
        return;
      }

      this._scheduleReconnect({ proactive: false });
    };
  }

  /** Delay before transient retry number `attempt` (1-based): base * 2^(n-1), capped. */
  _backoffDelay(attempt) {
    const delay = this._reconnectDelayMs * 2 ** Math.max(0, attempt - 1);
    return Math.min(delay, this._maxReconnectDelayMs);
  }

  _scheduleReconnect({ proactive }) {
    if (this._manualClose || this._reconnectTimer) return;
    if (!proactive && this._reconnectAttempts >= this._maxReconnectAttempts) {
      this._clearPendingPcm();
      this._onStatus(STATUS.ERROR);
      this._onError('Gemini canlı çeviri bağlantısı kesildi.');
      return;
    }

    let delay = this._reconnectDelayMs;
    if (!proactive) {
      this._reconnectAttempts += 1;
      delay = this._backoffDelay(this._reconnectAttempts);
    }

    const prevWs = this._ws;
    this._onStatus(STATUS.RECONNECTING);
    this._reconnectTimer = this._setTimeout(() => {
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
    }, delay);
  }

  _isReady() {
    return Boolean(this._ws && this._ws.readyState === 1 && this._setupReady);
  }

  _sendNow(int16Array) {
    const base64 = int16ToBase64(int16Array);
    this._ws.send(JSON.stringify(buildAudioInputMessage(base64, GEMINI_CONFIG.INPUT_SAMPLE_RATE)));
  }

  _enqueuePcm(int16Array) {
    const copy = new Int16Array(int16Array);
    this._pendingPcm.push(copy);
    this._pendingSamples += copy.length;
    while (this._pendingSamples > this._maxQueuedSamples && this._pendingPcm.length > 0) {
      const dropped = this._pendingPcm.shift();
      this._pendingSamples -= dropped.length;
    }
  }

  _flushPendingPcm() {
    while (this._pendingPcm.length > 0 && this._isReady()) {
      const chunk = this._pendingPcm.shift();
      this._pendingSamples -= chunk.length;
      this._sendNow(chunk);
    }
  }

  _clearPendingPcm() {
    this._pendingPcm = [];
    this._pendingSamples = 0;
  }

  /** Send a PCM chunk; while no socket is ready it is queued (bounded, ~3 s) and sent later. */
  sendPcmChunk(int16Array) {
    if (this._manualClose) {
      return false;
    }
    if (!this._isReady()) {
      this._enqueuePcm(int16Array);
      return false;
    }
    this._flushPendingPcm();
    this._sendNow(int16Array);
    return true;
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer) {
      this._clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  disconnect() {
    this._manualClose = true;
    this._setupReady = false;
    this._clearReconnectTimer();
    this._clearPendingPcm();
    const ws = this._ws;
    this._ws = null;
    if (ws && ws.readyState < 2) {
      ws.close(1000, 'user-stopped');
    }
    this._onStatus(STATUS.IDLE);
  }
}
