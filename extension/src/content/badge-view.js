import { STATUS } from '../shared/constants.js';

const BADGE_ID = 'yt-canli-dublaj-badge';

const BADGE_CONFIG = {
  [STATUS.CONNECTING]: { label: 'Bağlanıyor...', color: '#fbbf24' },
  [STATUS.ACTIVE]: { label: 'Canlı Türkçe Dublaj', color: '#4ade80' },
  [STATUS.RECONNECTING]: { label: 'Yeniden bağlanıyor...', color: '#fbbf24' },
  [STATUS.ERROR]: { label: 'Dublaj hatası', color: '#f87171' },
};

/** Renders and updates the lightweight live status pill inside the YouTube player. */
export function createBadgeView(doc = document) {
  let badgeEl = null;

  function remove() {
    if (badgeEl) {
      badgeEl.remove();
      badgeEl = null;
    }
  }

  function ensureMounted() {
    if (badgeEl && badgeEl.isConnected !== false) return badgeEl;
    badgeEl = null;
    const existing = doc.getElementById(BADGE_ID);
    if (existing && existing.isConnected !== false) {
      badgeEl = existing;
      return badgeEl;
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
      padding: '6px 11px',
      borderRadius: '999px',
      background: 'rgba(15, 17, 21, 0.86)',
      color: '#f3f5f8',
      border: '1px solid rgba(255, 255, 255, 0.16)',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontSize: '12px',
      fontWeight: '600',
      letterSpacing: '0.1px',
      pointerEvents: 'none',
      backdropFilter: 'blur(6px)',
      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.35)',
    });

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
    el.textContent = `● ${text}`;
  }

  return {
    update,
    remove,
  };
}
