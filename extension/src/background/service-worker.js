import { MSG, STATUS, TARGET } from '../shared/constants.js';
import { createSessionController } from './session-controller.js';

const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';

async function hasOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
  });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreenDocument()) {
    return;
  }
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
    justification: 'YouTube sekme sesini Gemini Live API üzerinden Türkçe dublaja çevirmek için.',
  });
}

async function closeOffscreen() {
  if (!(await hasOffscreenDocument())) {
    return;
  }
  await chrome.offscreen.closeDocument();
}

function getMediaStreamId(tabId) {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(streamId);
    });
  });
}

function getCapturedTabs() {
  return new Promise((resolve) => {
    if (!chrome.tabCapture?.getCapturedTabs) {
      resolve([]);
      return;
    }
    chrome.tabCapture.getCapturedTabs((tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) {
        resolve([]);
        return;
      }
      resolve(tabs);
    });
  });
}

const controller = createSessionController({
  storage: chrome.storage.local,
  sessionStorage: chrome.storage.session,
  getTab: (tabId) => chrome.tabs.get(tabId),
  getActiveTab: async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  },
  getMediaStreamId,
  getCapturedTabs,
  hasOffscreen: hasOffscreenDocument,
  ensureOffscreen,
  closeOffscreen,
  sendRuntimeMessage: (msg) => chrome.runtime.sendMessage(msg),
  sendTabMessage: (tabId, msg) => chrome.tabs.sendMessage(tabId, msg),
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-dubbing') {
    controller.toggleForTab().catch((err) => {
      console.error('Kısayol hatası:', err);
    });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  controller.handleTabRemoved(tabId).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target && message.target !== TARGET.BACKGROUND) {
    return false;
  }
  const type = message?.type;
  if (!type) return false;

  if (type === MSG.GET_STATE) {
    const senderTabId = sender?.tab?.id ?? null;
    if (senderTabId !== null) {
      // Content script: only the tab that owns the session may see its real (incl. ERROR) state.
      controller
        .getStateForTab(senderTabId)
        .then(sendResponse)
        .catch(() => sendResponse({ status: STATUS.IDLE, tabId: null, error: null }));
      return true;
    }
    controller
      .getSyncedState()
      .then(sendResponse)
      .catch(() => sendResponse(controller.getState()));
    return true;
  }

  if (type === MSG.START_DUBBING) {
    controller
      .startForTab({ tabId: message.tabId ?? null, streamId: message.streamId ?? null })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (type === MSG.STOP_DUBBING) {
    controller
      .stop()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (type === MSG.TOGGLE_DUBBING) {
    controller
      .toggleForTab({ tabId: message.tabId ?? null, streamId: message.streamId ?? null })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (type === MSG.UPDATE_VOLUMES) {
    controller
      .updateVolumes({
        originalVolume: message.originalVolume,
        dubVolume: message.dubVolume,
        ...(typeof message.speechIsolation === 'boolean'
          ? { speechIsolation: message.speechIsolation }
          : {}),
      })
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (type === MSG.OFFSCREEN_STATUS) {
    controller
      .handleOffscreenStatus({ status: message.status, error: message.error ?? null })
      .then((state) => sendResponse({ ok: true, state }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});
