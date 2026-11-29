import { base64ToInt16 } from '../audio/pcm-codec.js';
import { GeminiLiveTranslateClient } from '../gemini/live-translate-client.js';
import { GEMINI_CONFIG, SILENCE_AUTO_STOP, STATUS } from '../shared/constants.js';
import { normalizeSettings } from '../shared/settings.js';

function parsePcmSampleRate(mimeType, fallback = GEMINI_CONFIG.OUTPUT_SAMPLE_RATE) {
  const match = /rate=(\d+)/i.exec(mimeType || '');
  return match ? Number(match[1]) : fallback;
}

function peakAbs(int16Array) {
  let peak = 0;
  for (let i = 0; i < int16Array.length; i += 1) {
    const v = int16Array[i] < 0 ? -int16Array[i] : int16Array[i];
    if (v > peak) peak = v;
  }
  return peak;
}

export function silenceStopMessage(timeoutMs = SILENCE_AUTO_STOP.TIMEOUT_MS) {
  const minutes = Math.max(1, Math.round(timeoutMs / 60000));
  return `Video ${minutes} dakikadır sessiz olduğu için dublaj durduruldu.`;
}

/** Orchestrates tab audio capture, WebAudio routing, and Gemini Live Translate streaming. */
export function createOffscreenController({
  getTabAudioStream,
  createAudioContext,
  createWorkletNode,
  workletUrls,
  createGeminiClient = (opts) => new GeminiLiveTranslateClient(opts),
  onStatus = () => {},
  now = () => Date.now(),
  setIntervalFn = (fn, ms) => setInterval(fn, ms),
  clearIntervalFn = (id) => clearInterval(id),
  silenceTimeoutMs = SILENCE_AUTO_STOP.TIMEOUT_MS,
  silenceCheckIntervalMs = SILENCE_AUTO_STOP.CHECK_INTERVAL_MS,
  silencePeakThreshold = SILENCE_AUTO_STOP.PEAK_THRESHOLD,
}) {
  let audioCtx = null;
  let stream = null;
  let sourceNode = null;
  let originalGainNode = null;
  let dubGainNode = null;
  let dubLimiterNode = null;
  let highpassFilter = null;
  let presenceFilter = null;
  let lowpassFilter = null;
  let captureNode = null;
  let playbackNode = null;
  let geminiClient = null;
  let isStopping = false;
  let currentStatus = STATUS.IDLE;
  let currentTabId = null;
  let currentError = null;
  let currentSpeechIsolation = true;
  let silenceTimer = null;
  let lastAudibleAt = 0;

  function clearSilenceWatch() {
    if (silenceTimer !== null) {
      clearIntervalFn(silenceTimer);
      silenceTimer = null;
    }
  }

  async function checkSilence() {
    // Runs on a timer, not per chunk: a paused tab may produce no chunks at all.
    if (silenceTimer === null || isStopping) return;
    if (now() - lastAudibleAt < silenceTimeoutMs) return;
    clearSilenceWatch();
    const message = silenceStopMessage(silenceTimeoutMs);
    await stop();
    currentStatus = STATUS.ERROR;
    currentError = message;
    onStatus({ status: STATUS.ERROR, error: message });
  }

  function startSilenceWatch() {
    clearSilenceWatch();
    lastAudibleAt = now();
    silenceTimer = setIntervalFn(() => {
      checkSilence().catch(() => {});
    }, silenceCheckIntervalMs);
  }

  function applySpeechIsolationFilters(enabled) {
    currentSpeechIsolation = Boolean(enabled);
    if (highpassFilter) {
      highpassFilter.frequency.value = currentSpeechIsolation ? 85 : 20;
    }
    if (presenceFilter) {
      presenceFilter.gain.value = currentSpeechIsolation ? 3.5 : 0;
    }
    if (lowpassFilter) {
      lowpassFilter.frequency.value = currentSpeechIsolation ? 7200 : 7800;
    }
    captureNode?.port.postMessage({
      type: 'speech-isolation',
      enabled: currentSpeechIsolation,
    });
  }

  function getState() {
    return {
      status: currentStatus,
      tabId: currentTabId,
      error: currentError,
    };
  }

  function setVolumes({ originalVolume, dubVolume, speechIsolation }) {
    const normalized = normalizeSettings({
      originalVolume,
      dubVolume,
      speechIsolation:
        typeof speechIsolation === 'boolean' ? speechIsolation : currentSpeechIsolation,
    });
    if (originalGainNode) {
      originalGainNode.gain.value = normalized.originalVolume / 100;
    }
    if (dubGainNode) {
      dubGainNode.gain.value = normalized.dubVolume / 100;
    }
    if (typeof speechIsolation === 'boolean') {
      applySpeechIsolationFilters(normalized.speechIsolation);
    }
  }

  function getVolumes() {
    return {
      originalGain: originalGainNode ? originalGainNode.gain.value : 0,
      dubGain: dubGainNode ? dubGainNode.gain.value : 1,
      speechIsolation: currentSpeechIsolation,
    };
  }

  async function stop() {
    if (isStopping) return;
    isStopping = true;
    try {
      clearSilenceWatch();
      currentStatus = STATUS.IDLE;
      currentTabId = null;
      currentError = null;
      if (geminiClient) {
        geminiClient.disconnect();
        geminiClient = null;
      }
      if (captureNode) {
        captureNode.port.onmessage = null;
        captureNode.disconnect();
        captureNode = null;
      }
      if (highpassFilter) {
        highpassFilter.disconnect();
        highpassFilter = null;
      }
      if (presenceFilter) {
        presenceFilter.disconnect();
        presenceFilter = null;
      }
      if (lowpassFilter) {
        lowpassFilter.disconnect();
        lowpassFilter = null;
      }
      if (playbackNode) {
        playbackNode.port.postMessage({ type: 'clear' });
        playbackNode.disconnect();
        playbackNode = null;
      }
      if (sourceNode) {
        sourceNode.disconnect();
        sourceNode = null;
      }
      if (originalGainNode) {
        originalGainNode.disconnect();
        originalGainNode = null;
      }
      if (dubGainNode) {
        dubGainNode.disconnect();
        dubGainNode = null;
      }
      if (dubLimiterNode) {
        dubLimiterNode.disconnect();
        dubLimiterNode = null;
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        stream = null;
      }
      if (audioCtx && audioCtx.state !== 'closed') {
        await Promise.race([
          audioCtx.close().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 500)),
        ]);
      }
      audioCtx = null;
    } finally {
      isStopping = false;
    }
  }

  async function start({ streamId, tabId = null, settings }) {
    await stop();
    const normalized = normalizeSettings(settings);
    currentTabId = tabId;
    currentStatus = STATUS.CONNECTING;
    currentError = null;
    currentSpeechIsolation = normalized.speechIsolation;

    stream = await getTabAudioStream(streamId);
    audioCtx = createAudioContext();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }

    await audioCtx.audioWorklet.addModule(workletUrls.capture);
    await audioCtx.audioWorklet.addModule(workletUrls.playback);

    sourceNode = audioCtx.createMediaStreamSource(stream);
    originalGainNode = audioCtx.createGain();
    originalGainNode.gain.value = normalized.originalVolume / 100;
    sourceNode.connect(originalGainNode);
    originalGainNode.connect(audioCtx.destination);

    captureNode = createWorkletNode(audioCtx, 'dub-capture-processor', {
      processorOptions: {
        batchSize: 1024,
        targetSampleRate: GEMINI_CONFIG.INPUT_SAMPLE_RATE,
        speechIsolation: normalized.speechIsolation,
      },
    });

    if (typeof audioCtx.createBiquadFilter === 'function') {
      highpassFilter = audioCtx.createBiquadFilter();
      highpassFilter.type = 'highpass';
      highpassFilter.Q.value = 0.707;

      presenceFilter = audioCtx.createBiquadFilter();
      presenceFilter.type = 'peaking';
      presenceFilter.frequency.value = 2500;
      presenceFilter.Q.value = 1.0;

      lowpassFilter = audioCtx.createBiquadFilter();
      lowpassFilter.type = 'lowpass';
      lowpassFilter.Q.value = 0.707;

      applySpeechIsolationFilters(normalized.speechIsolation);
      sourceNode.connect(highpassFilter);
      highpassFilter.connect(presenceFilter);
      presenceFilter.connect(lowpassFilter);
      lowpassFilter.connect(captureNode);
    } else {
      sourceNode.connect(captureNode);
    }

    playbackNode = createWorkletNode(audioCtx, 'dub-playback-processor', {
      processorOptions: { sourceSampleRate: GEMINI_CONFIG.OUTPUT_SAMPLE_RATE },
    });
    dubGainNode = audioCtx.createGain();
    dubGainNode.gain.value = normalized.dubVolume / 100;
    playbackNode.connect(dubGainNode);

    if (typeof audioCtx.createDynamicsCompressor === 'function') {
      dubLimiterNode = audioCtx.createDynamicsCompressor();
      dubLimiterNode.threshold.value = -4;
      dubLimiterNode.knee.value = 6;
      dubLimiterNode.ratio.value = 12;
      dubLimiterNode.attack.value = 0.003;
      dubLimiterNode.release.value = 0.15;
      dubGainNode.connect(dubLimiterNode);
      dubLimiterNode.connect(audioCtx.destination);
    } else {
      dubGainNode.connect(audioCtx.destination);
    }

    let lastError = null;
    geminiClient = createGeminiClient({
      apiKey: normalized.apiKey,
      targetLanguageCode: GEMINI_CONFIG.TARGET_LANGUAGE_CODE,
      onStatus: (status) => {
        if (isStopping) return;
        currentStatus = status;
        currentError = status === STATUS.ERROR ? lastError : null;
        onStatus({
          status,
          error: currentError,
        });
      },
      onAudio: ({ mimeType, data }) => {
        if (!playbackNode) return;
        const pcm = base64ToInt16(data);
        const sampleRate = parsePcmSampleRate(mimeType, GEMINI_CONFIG.OUTPUT_SAMPLE_RATE);
        playbackNode.port.postMessage(
          { type: 'audio', buffer: pcm.buffer, sampleRate },
          [pcm.buffer],
        );
      },
      onInterrupted: () => {
        playbackNode?.port.postMessage({ type: 'clear' });
      },
      onError: (errorMessage) => {
        lastError = errorMessage;
        currentStatus = STATUS.ERROR;
        currentError = errorMessage;
        onStatus({ status: STATUS.ERROR, error: errorMessage });
      },
    });

    captureNode.port.onmessage = (event) => {
      if (event?.data?.type === 'pcm-chunk' && event.data.buffer && geminiClient) {
        const pcm = new Int16Array(event.data.buffer);
        if (peakAbs(pcm) >= silencePeakThreshold) {
          lastAudibleAt = now();
        }
        geminiClient.sendPcmChunk(pcm);
      }
    };

    startSilenceWatch();
    geminiClient.connect();
  }

  return {
    start,
    stop,
    setVolumes,
    getVolumes,
    getState,
  };
}
