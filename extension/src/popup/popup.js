import { MSG } from '../shared/constants.js';
import { createPopupController } from './popup-controller.js';

const el = {
  statusPill: document.getElementById('status-pill'),
  toggleBtn: document.getElementById('toggle-btn'),
  tabWarning: document.getElementById('tab-warning'),
  errorBanner: document.getElementById('error-banner'),
  presetMuteBtn: document.getElementById('preset-mute'),
  presetBgBtn: document.getElementById('preset-bg'),
  originalSlider: document.getElementById('original-volume'),
  originalValue: document.getElementById('original-volume-val'),
  dubSlider: document.getElementById('dub-volume'),
  dubValue: document.getElementById('dub-volume-val'),
  apiKeyInput: document.getElementById('api-key'),
  toggleKeyVisibility: document.getElementById('toggle-key-vis'),
  saveKeyBtn: document.getElementById('save-key-btn'),
  keyFeedback: document.getElementById('key-feedback'),
};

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

const controller = createPopupController({
  storage: chrome.storage.local,
  getActiveTab: async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  },
  getMediaStreamId,
  sendMessage: (msg) => chrome.runtime.sendMessage(msg),
});

function showError(msg) {
  if (msg) {
    el.errorBanner.textContent = msg;
    el.errorBanner.hidden = false;
  } else {
    el.errorBanner.textContent = '';
    el.errorBanner.hidden = true;
  }
}

function render(snapshot) {
  el.statusPill.textContent = snapshot.statusLabel;
  el.statusPill.dataset.status = snapshot.state.status;

  el.toggleBtn.textContent = snapshot.running ? 'Dublajı Durdur' : 'Türkçe Dublajı Başlat';
  el.toggleBtn.classList.toggle('is-running', snapshot.running);

  el.tabWarning.hidden = snapshot.isYouTubeTab || snapshot.running;
  showError(snapshot.state.error);

  const orig = snapshot.settings.originalVolume;
  const dub = snapshot.settings.dubVolume;
  el.originalSlider.value = String(orig);
  el.originalValue.textContent = `%${orig}`;
  el.presetMuteBtn.classList.toggle('is-selected', orig === 0);
  el.presetBgBtn.classList.toggle('is-selected', orig === 15);

  el.dubSlider.value = String(dub);
  el.dubValue.textContent = `%${dub}`;
}

async function boot() {
  const snapshot = await controller.init();
  el.apiKeyInput.value = snapshot.settings.apiKey;
  render(snapshot);

  el.toggleBtn.addEventListener('click', async () => {
    el.toggleBtn.disabled = true;
    try {
      const res = await controller.toggleDubbing();
      render(res.snapshot);
      if (!res.ok && res.error) {
        showError(res.error);
      }
    } catch (err) {
      showError(err.message);
    } finally {
      el.toggleBtn.disabled = false;
    }
  });

  el.presetMuteBtn.addEventListener('click', async () => {
    await controller.applyOriginalPreset(0);
    render(controller.getSnapshot());
  });

  el.presetBgBtn.addEventListener('click', async () => {
    await controller.applyOriginalPreset(15);
    render(controller.getSnapshot());
  });

  el.originalSlider.addEventListener('input', async () => {
    const val = Number(el.originalSlider.value);
    await controller.updateVolumes({ originalVolume: val });
    render(controller.getSnapshot());
  });

  el.dubSlider.addEventListener('input', async () => {
    const val = Number(el.dubSlider.value);
    await controller.updateVolumes({ dubVolume: val });
    render(controller.getSnapshot());
  });

  el.toggleKeyVisibility.addEventListener('click', () => {
    const isHidden = el.apiKeyInput.type === 'password';
    el.apiKeyInput.type = isHidden ? 'text' : 'password';
    el.toggleKeyVisibility.textContent = isHidden ? 'Gizle' : 'Göster';
  });

  el.saveKeyBtn.addEventListener('click', async () => {
    const res = await controller.saveApiKey(el.apiKeyInput.value);
    if (res.ok) {
      el.keyFeedback.textContent = 'API anahtarı yerel olarak kaydedildi.';
      el.keyFeedback.className = 'feedback is-ok';
      showError(null);
    } else {
      el.keyFeedback.textContent = res.error;
      el.keyFeedback.className = 'feedback is-err';
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === MSG.STATE_CHANGED && msg.state) {
      render(controller.applyExternalState(msg.state));
    }
  });
}

boot();
