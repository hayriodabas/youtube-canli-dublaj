import { base64ToInt16 } from '../audio/pcm-codec.js';
import { GeminiLiveTranslateClient } from '../gemini/live-translate-client.js';
import { GEMINI_CONFIG, STATUS } from '../shared/constants.js';
import { normalizeSettings } from '../shared/settings.js';

function parsePcmSampleRate(mimeType, fallback = GEMINI_CONFIG.OUTPUT_SAMPLE_RATE) {
  const match = /rate=(\d+)/i.exec(mimeType || '');
  return match ? Number(match[1]) : fallback;
}

/** Orchestrates tab audio capture, WebAudio routing, and Gemini Live Translate streaming. */
export function createOffscreenController({
  getTabAudioStream,
  createAudioContext,
  createWorkletNode,
  workletUrls,
  createGeminiClient = (opts) => new GeminiLiveTranslateClient(opts),
  onStatus = () => {},
}) {
  let audioCtx = null;
  let stream = null;
  let sourceNode = null;
  let originalGainNode = null;
  let dubGainNode = null;
  let captureNode = null;
  let playbackNode = null;
  let geminiClient = null;
  let isStopping = false;
  let currentStatus = STATUS.IDLE;
  let currentTabId = null;
  let currentError = null;

  function getState() {
    return {
      status: currentStatus,
      tabId: currentTabId,
      error: currentError,
    };
  }

  function setVolumes({ originalVolume, dubVolume }) {
    const normalized = normalizeSettings({ originalVolume, dubVolume });
    if (originalGainNode) {
      originalGainNode.gain.value = normalized.originalVolume / 100;
    }
    if (dubGainNode) {
      dubGainNode.gain.value = normalized.dubVolume / 100;
    }
  }

  function getVolumes() {
    return {
      originalGain: originalGainNode ? originalGainNode.gain.value : 0,
      dubGain: dubGainNode ? dubGainNode.gain.value : 1,
    };
  }

  async function stop() {
    if (isStopping) return;
    isStopping = true;
    try {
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
      processorOptions: { batchSize: 1024, targetSampleRate: GEMINI_CONFIG.INPUT_SAMPLE_RATE },
    });
    sourceNode.connect(captureNode);

    playbackNode = createWorkletNode(audioCtx, 'dub-playback-processor', {
      processorOptions: { sourceSampleRate: GEMINI_CONFIG.OUTPUT_SAMPLE_RATE },
    });
    dubGainNode = audioCtx.createGain();
    dubGainNode.gain.value = normalized.dubVolume / 100;
    playbackNode.connect(dubGainNode);
    dubGainNode.connect(audioCtx.destination);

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
        geminiClient.sendPcmChunk(new Int16Array(event.data.buffer));
      }
    };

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
