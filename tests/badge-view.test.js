import test from 'node:test';
import assert from 'node:assert/strict';
import { createBadgeView } from '../extension/src/content/badge-view.js';
import { STATUS } from '../extension/src/shared/constants.js';

function createFakeDom({ hasPlayer = true, muted = false } = {}) {
  function makeElement(tag) {
    return {
      tagName: tag.toUpperCase(),
      id: '',
      style: {},
      dataset: {},
      children: [],
      textContent: '',
      removed: false,
      appendChild(child) {
        this.children.push(child);
        return child;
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

test('badge-view mounts inside #movie_player, displays Turkish status, warns if muted, and removes on idle', () => {
  const { doc, player, video } = createFakeDom({ hasPlayer: true, muted: true });
  const badge = createBadgeView(doc);

  badge.update({ status: STATUS.ACTIVE });
  assert.equal(player.children.length, 1);
  const el = player.children[0];
  assert.equal(el.dataset.status, STATUS.ACTIVE);
  assert.match(el.textContent, /Canlı Türkçe Dublaj/i);
  assert.match(el.textContent, /sesi kapalı/i);

  video.muted = false;
  badge.update({ status: STATUS.RECONNECTING });
  assert.match(el.textContent, /Yeniden bağlanıyor/i);

  badge.update({ status: STATUS.ERROR, error: 'Bağlantı kesildi.' });
  assert.match(el.textContent, /Bağlantı kesildi/i);

  // Simulate SPA navigation detaching old player badge
  el.isConnected = false;
  badge.update({ status: STATUS.ACTIVE });
  assert.equal(player.children.length, 2);
  assert.equal(player.children[1].dataset.status, STATUS.ACTIVE);

  badge.update({ status: STATUS.IDLE });
  assert.equal(player.children[1].removed, true);
});
