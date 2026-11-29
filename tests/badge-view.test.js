import test from 'node:test';
import assert from 'node:assert/strict';
import { createBadgeView } from '../extension/src/content/badge-view.js';
import { STATUS } from '../extension/src/shared/constants.js';

function createFakeDom({ hasPlayer = true, muted = false } = {}) {
  function makeElement(tag) {
    return {
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      style: {},
      dataset: {},
      children: [],
      listeners: {},
      textContent: '',
      removed: false,
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(evt, fn) {
        this.listeners[evt] = fn;
      },
      click() {
        this.listeners.click?.({ stopPropagation() {}, preventDefault() {} });
      },
      remove() {
        this.removed = true;
      },
      setAttribute(k, v) {
        this[k] = v;
      },
    };
  }

  const player = hasPlayer ? makeElement('div') : null;
  const body = makeElement('body');
  const video = { muted, volume: muted ? 0 : 1 };

  const doc = {
    createElement: (tag) => makeElement(tag),
    getElementById: (id) => (id === 'yt-canli-dublaj-badge' ? null : null),
    querySelector(selector) {
      if (selector === '#movie_player') return player;
      if (selector === 'video') return video;
      return null;
    },
    body,
  };

  return { doc, player, body, video };
}

test('badge-view mounts inside #movie_player, displays Turkish status, warns if muted, stops on click, and removes on idle', () => {
  const { doc, player, video } = createFakeDom({ hasPlayer: true, muted: true });
  let stoppedCount = 0;
  const badge = createBadgeView(doc, {
    onStop: () => {
      stoppedCount += 1;
    },
  });

  badge.update({ status: STATUS.ACTIVE });
  assert.equal(player.children.length, 1);
  const el = player.children[0];
  assert.equal(el.dataset.status, STATUS.ACTIVE);
  const labelNode = el.children[0];
  const stopBtn = el.children[1];
  assert.match(labelNode.textContent, /Canlı Türkçe Dublaj/i);
  assert.match(labelNode.textContent, /sesi kapalı/i);
  assert.equal(stopBtn.textContent, 'Durdur');

  stopBtn.click();
  assert.equal(stoppedCount, 1);

  video.muted = false;
  badge.update({ status: STATUS.RECONNECTING });
  assert.match(labelNode.textContent, /Yeniden bağlanıyor/i);

  badge.update({ status: STATUS.ERROR, error: 'Bağlantı kesildi.' });
  assert.match(labelNode.textContent, /Bağlantı kesildi/i);

  // Simulate SPA navigation detaching old player badge
  el.isConnected = false;
  badge.update({ status: STATUS.ACTIVE });
  assert.equal(player.children.length, 2);
  assert.equal(player.children[1].dataset.status, STATUS.ACTIVE);

  badge.update({ status: STATUS.IDLE });
  assert.equal(player.children[1].removed, true);
});

function createFakeTimers() {
  let nextId = 1;
  const pending = new Map();
  return {
    setTimeout(fn, ms) {
      const id = nextId++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    pending,
    fireAll() {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, t] of entries) t.fn();
    },
  };
}

function buttonsOf(el) {
  return el.children.filter((c) => c.tagName === 'BUTTON');
}

test('badge-view auto-hides ERROR after ~10s, offers a Kapat button, and stays hidden on repeated refreshes', () => {
  const { doc, player } = createFakeDom();
  const timers = createFakeTimers();
  const badge = createBadgeView(doc, {
    onStop: () => {},
    setTimeoutFn: timers.setTimeout,
    clearTimeoutFn: timers.clearTimeout,
  });

  badge.update({ status: STATUS.ERROR, error: 'Bağlantı kesildi.' });
  const el = player.children[0];
  const [stopBtn, closeBtn] = buttonsOf(el);
  assert.equal(stopBtn.style.display, 'none');
  assert.equal(closeBtn.textContent, 'Kapat');
  assert.notEqual(closeBtn.style.display, 'none');
  assert.equal(timers.pending.size, 1);
  const [{ ms }] = [...timers.pending.values()];
  assert.ok(ms >= 8000 && ms <= 12000, `auto-hide delay should be ~10s, got ${ms}`);

  // Same error re-rendered (volumechange / SPA refresh) must not extend the timer.
  badge.update({ status: STATUS.ERROR, error: 'Bağlantı kesildi.' });
  assert.equal(timers.pending.size, 1);

  timers.fireAll();
  assert.equal(el.removed, true);

  // Content script refreshes with its cached ERROR payload: badge must not come back.
  badge.update({ status: STATUS.ERROR, error: 'Bağlantı kesildi.' });
  assert.equal(player.children.length, 1);

  // A new session (non-error status) shows the badge again.
  badge.update({ status: STATUS.CONNECTING });
  assert.equal(player.children.length, 2);
  assert.equal(player.children[1].dataset.status, STATUS.CONNECTING);
});

test('badge-view Kapat button removes the error badge at once and cancels the timer', () => {
  const { doc, player } = createFakeDom();
  const timers = createFakeTimers();
  const badge = createBadgeView(doc, {
    setTimeoutFn: timers.setTimeout,
    clearTimeoutFn: timers.clearTimeout,
  });

  badge.update({ status: STATUS.ERROR, error: 'Video 10 dakikadır sessiz.' });
  const el = player.children[0];
  const closeBtn = buttonsOf(el)[1];
  closeBtn.click();
  assert.equal(el.removed, true);
  assert.equal(timers.pending.size, 0);
});

test('badge-view cancels the error timer when a non-error update or remove() arrives', () => {
  const { doc, player } = createFakeDom();
  const timers = createFakeTimers();
  const badge = createBadgeView(doc, {
    onStop: () => {},
    setTimeoutFn: timers.setTimeout,
    clearTimeoutFn: timers.clearTimeout,
  });

  badge.update({ status: STATUS.ERROR, error: 'x' });
  assert.equal(timers.pending.size, 1);
  badge.update({ status: STATUS.RECONNECTING });
  assert.equal(timers.pending.size, 0);
  const el = player.children[0];
  const [stopBtn, closeBtn] = buttonsOf(el);
  assert.equal(stopBtn.style.display, 'inline-block');
  assert.equal(closeBtn.style.display, 'none');
  assert.equal(el.removed, false);

  badge.update({ status: STATUS.ERROR, error: 'y' });
  assert.equal(timers.pending.size, 1);
  badge.remove();
  assert.equal(timers.pending.size, 0);
});

test('badge-view: IDLE after a dismissed error unlocks the badge so a following new ERROR is shown', () => {
  const { doc, player } = createFakeDom();
  const timers = createFakeTimers();
  const badge = createBadgeView(doc, {
    setTimeoutFn: timers.setTimeout,
    clearTimeoutFn: timers.clearTimeout,
  });

  badge.update({ status: STATUS.ERROR, error: 'Eski hata.' });
  buttonsOf(player.children[0])[1].click(); // Kapat
  assert.equal(player.children[0].removed, true);

  badge.update({ status: STATUS.IDLE });
  badge.update({ status: STATUS.ERROR, error: 'Ses yakalama başlatılamadı: x' });
  assert.equal(player.children.length, 2);
  assert.equal(player.children[1].removed, false);
  assert.match(player.children[1].children[0].textContent, /Ses yakalama başlatılamadı/);
  assert.equal(timers.pending.size, 1);

  // IDLE also cancels a pending auto-hide timer.
  badge.update({ status: STATUS.IDLE });
  assert.equal(timers.pending.size, 0);
});
