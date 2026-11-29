import { STATUS } from '../shared/constants.js';

const BADGE_ID = 'yt-canli-dublaj-badge';
export const ERROR_AUTO_HIDE_MS = 10000;

const BADGE_CONFIG = {
  [STATUS.CONNECTING]: { label: 'Bağlanıyor...', color: '#fbbf24' },
  [STATUS.ACTIVE]: { label: 'Canlı Türkçe Dublaj', color: '#4ade80' },
  [STATUS.RECONNECTING]: { label: 'Yeniden bağlanıyor...', color: '#fbbf24' },
  [STATUS.ERROR]: { label: 'Dublaj hatası', color: '#f87171' },
};

/** Renders and updates the lightweight live status pill inside the YouTube player. */
export function createBadgeView(
  doc = document,
  {
    onStop = null,
    errorAutoHideMs = ERROR_AUTO_HIDE_MS,
    setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn = (id) => clearTimeout(id),
  } = {},
) {
  let badgeEl = null;
  let labelEl = null;
  let stopBtn = null;
  let closeBtn = null;
  let errorTimer = null;
  // Set once an error badge was closed (timer or Kapat); cleared by the next non-error status so a
  // cached ERROR payload re-rendered on SPA navigation / volume changes does not bring it back.
  let errorDismissed = false;

  function cancelErrorTimer() {
    if (errorTimer !== null) {
      clearTimeoutFn(errorTimer);
      errorTimer = null;
    }
  }

  function remove() {
    cancelErrorTimer();
    if (badgeEl) {
      badgeEl.remove();
      badgeEl = null;
      labelEl = null;
      stopBtn = null;
      closeBtn = null;
    }
  }

  function dismissError() {
    errorDismissed = true;
    remove();
  }

  function createPillButton(text, background, onClick) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    Object.assign(btn.style, {
      border: '0',
      borderRadius: '999px',
      padding: '2px 8px',
      background,
      color: '#ffffff',
      fontSize: '11px',
      fontWeight: '650',
      cursor: 'pointer',
      lineHeight: '1.4',
    });
    btn.addEventListener('click', (event) => {
      event?.stopPropagation?.();
      event?.preventDefault?.();
      onClick();
    });
    return btn;
  }

  function ensureMounted() {
    if (badgeEl && badgeEl.isConnected !== false) return badgeEl;
    badgeEl = null;
    labelEl = null;
    stopBtn = null;
    closeBtn = null;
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

    stopBtn = createPillButton('Durdur', 'rgba(239, 68, 68, 0.9)', () => onStop?.());
    el.appendChild(stopBtn);

    closeBtn = createPillButton('Kapat', 'rgba(148, 163, 184, 0.55)', dismissError);
    closeBtn.style.display = 'none';
    el.appendChild(closeBtn);

    host.appendChild(el);
    badgeEl = el;
    return badgeEl;
  }

  function update({ status, error = null }) {
    const isError = status === STATUS.ERROR;
    if (!isError) {
      cancelErrorTimer();
      errorDismissed = false;
    } else if (errorDismissed) {
      return;
    }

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
      stopBtn.style.display = isError ? 'none' : 'inline-block';
    }
    if (closeBtn) {
      closeBtn.style.display = isError ? 'inline-block' : 'none';
    }
    if (isError && errorTimer === null) {
      errorTimer = setTimeoutFn(() => {
        errorTimer = null;
        dismissError();
      }, errorAutoHideMs);
    }
  }

  return {
    update,
    remove,
  };
}
