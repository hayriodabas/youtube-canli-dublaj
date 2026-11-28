import { MSG, STATUS, TARGET } from '../shared/constants.js';
import { createOffscreenController } from './offscreen-controller.js';

const controller = createOffscreenController({
  getTabAudioStream: (streamId) =>
    navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    }),
  createAudioContext: () => new AudioContext(),
  createWorkletNode: (ctx, name, options) => new AudioWorkletNode(ctx, name, options),
  workletUrls: {
    capture: chrome.runtime.getURL('src/audio/capture-worklet.js'),
    playback: chrome.runtime.getURL('src/audio/playback-worklet.js'),
  },
  onStatus: ({ status, error }) => {
    chrome.runtime
      .sendMessage({
        target: TARGET.BACKGROUND,
        type: MSG.OFFSCREEN_STATUS,
        status,
        error: error ?? null,
      })
      .catch(() => {});
  },
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target && message.target !== TARGET.OFFSCREEN) {
    return false;
  }
  if (!message?.type) return false;

  if (message.type === MSG.OFFSCREEN_START) {
    controller
      .start({
        streamId: message.streamId,
        tabId: message.tabId ?? null,
        settings: message.settings,
      })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        chrome.runtime
          .sendMessage({
            target: TARGET.BACKGROUND,
            type: MSG.OFFSCREEN_STATUS,
            status: STATUS.ERROR,
            error: `Ses yakalama başlatılamadı: ${err.message}`,
          })
          .catch(() => {});
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (message.type === MSG.OFFSCREEN_GET_STATUS) {
    sendResponse(controller.getState());
    return false;
  }

  if (message.type === MSG.OFFSCREEN_STOP) {
    controller
      .stop()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === MSG.OFFSCREEN_VOLUMES) {
    controller.setVolumes({
      originalVolume: message.originalVolume,
      dubVolume: message.dubVolume,
      speechIsolation: message.speechIsolation,
    });
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
