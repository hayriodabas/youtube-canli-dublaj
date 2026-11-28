import { STATUS } from '../shared/constants.js';

const BADGE_ID = 'yt-canli-dublaj-badge';

const BADGE_CONFIG = {
  [STATUS.CONNECTING]: { label: 'Bağlanıyor...', color: '#fbbf24' },
  [STATUS.ACTIVE]: { label: 'Canlı Türkçe Dublaj', color: '#4ade80' },
  [STATUS.RECONNECTING]: { label: 'Yeniden bağlanıyor...', color: '#fbbf24' },
  [STATUS.ERROR]: { label: 'Dublaj hatası', color: '#f87171' },
};

/** Renders and updates the lightweight live status pill inside the YouTube player. */
export function createBadgeView(doc = document, { onStop = null } = {}) {
  let badgeEl = null;
  let labelEl = null;
  let stopBtn = null;

  function remove() {
    if (badgeEl) {
      badgeEl.remove();
      badgeEl = null;
      labelEl = null;
      stopBtn = null;
    }
  }

  function ensureMounted() {
    if (badgeEl && badgeEl.isConnected !== false) return badgeEl;
    badgeEl = null;
    labelEl = null;
    stopBtn = null;
    const existing = doc.getElementById(BADGE_ID);
    if (existing && existing.isConnected !== false) {
      existing.remove();
    }

    const host = doc.querySelector('#movie_player') || doc.body;
    if (!host) return null;

    const el = doc.createElement('div');
    el.id = BADGE_ID;
    Object.assign(el.style, {
      position: host === doc.body ? 'fixed' : 'absolute',
      top: '14px',
      right: '14px',
      zIndex: '2147483647',
      display: 'inline-flex',
      alignItems: 'center',
      gap: '8px',
      padding: '6px 10px',
      borderRadius: '999px',
      background: 'rgba(15, 17, 21, 0.88)',
      color: '#f3f5f8',
      border: '1px solid rgba(255, 255, 255, 0.18)',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontSize: '12px',
      fontWeight: '600',
      letterSpacing: '0.1px',
      pointerEvents: 'auto',
      backdropFilter: 'blur(6px)',
      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.35)',
    });

    labelEl = doc.createElement('span');
    el.appendChild(labelEl);

    stopBtn = doc.createElement('button');
    stopBtn.type = 'button';
    stopBtn.textContent = 'Durdur';
    Object.assign(stopBtn.style, {
      border: '0',
      borderRadius: '999px',
      padding: '2px 8px',
      background: 'rgba(239, 68, 68, 0.9)',
      color: '#ffffff',
      fontSize: '11px',
      fontWeight: '650',
      cursor: 'pointer',
      lineHeight: '1.4',
    });
    stopBtn.addEventListener('click', (event) => {
      event?.stopPropagation?.();
      event?.preventDefault?.();
      onStop?.();
    });
    el.appendChild(stopBtn);

    host.appendChild(el);
    badgeEl = el;
    return badgeEl;
  }

  function update({ status, error = null }) {
    if (!status || status === STATUS.IDLE) {
      remove();
      return;
    }

    const el = ensureMounted();
    if (!el) return;

    const cfg = BADGE_CONFIG[status] || BADGE_CONFIG[STATUS.ERROR];
    let text = status === STATUS.ERROR && error ? error : cfg.label;

    if (status === STATUS.ACTIVE) {
      const video = doc.querySelector('video');
      if (video && (video.muted || video.volume === 0)) {
        text += ' • YouTube sesi kapalı — çeviri için açın';
      }
    }

    el.dataset.status = status;
    el.style.borderColor = cfg.color;
    labelEl.textContent = `● ${text}`;
    if (stopBtn) {
      stopBtn.style.display = status === STATUS.ERROR ? 'none' : 'inline-block';
    }
  }

  return {
    update,
    remove,
  };
}
