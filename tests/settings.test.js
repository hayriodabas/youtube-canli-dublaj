import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  GEMINI_CONFIG,
  MSG,
  STATUS,
} from '../extension/src/shared/constants.js';
import {
  isYouTubeUrl,
  loadSettings,
  normalizeSettings,
  saveSettings,
  validateApiKey,
} from '../extension/src/shared/settings.js';

test('constants define gemini-3.5-live-translate-preview and Turkish target', () => {
  assert.equal(GEMINI_CONFIG.MODEL, 'models/gemini-3.5-live-translate-preview');
  assert.equal(GEMINI_CONFIG.TARGET_LANGUAGE_CODE, 'tr');
  assert.equal(GEMINI_CONFIG.INPUT_SAMPLE_RATE, 16000);
  assert.equal(GEMINI_CONFIG.OUTPUT_SAMPLE_RATE, 24000);
  assert.equal(STATUS.ACTIVE, 'active');
  assert.equal(MSG.START_DUBBING, 'START_DUBBING');
});

test('normalizeSettings applies defaults and clamps volume bounds', () => {
  assert.deepEqual(normalizeSettings(), DEFAULT_SETTINGS);
  assert.deepEqual(
    normalizeSettings({
      apiKey: '  AIza1234567890  ',
      originalVolume: -15,
      dubVolume: 260,
      speechIsolation: false,
    }),
    { apiKey: 'AIza1234567890', originalVolume: 0, dubVolume: 200, speechIsolation: false },
  );
  assert.deepEqual(
    normalizeSettings({ apiKey: null, originalVolume: 'abc', dubVolume: 85 }),
    { apiKey: '', originalVolume: 0, dubVolume: 85, speechIsolation: true },
  );
});

test('validateApiKey rejects blank, whitespace-containing, or short keys with Turkish reason', () => {
  assert.equal(validateApiKey('').valid, false);
  assert.match(validateApiKey('   ').reason, /API anahtarı/i);
  assert.equal(validateApiKey('short').valid, false);
  assert.equal(validateApiKey('AIza12345 67890').valid, false);
  assert.deepEqual(validateApiKey('  AIzaSyTestKey123456  '), {
    valid: true,
    key: 'AIzaSyTestKey123456',
  });
});

test('isYouTubeUrl accepts YouTube watch/shorts/music URLs and rejects other sites', () => {
  assert.equal(isYouTubeUrl('https://www.youtube.com/watch?v=abc'), true);
  assert.equal(isYouTubeUrl('https://m.youtube.com/shorts/xyz'), true);
  assert.equal(isYouTubeUrl('https://music.youtube.com/watch?v=123'), true);
  assert.equal(isYouTubeUrl('https://vimeo.com/123'), false);
  assert.equal(isYouTubeUrl('chrome://extensions'), false);
  assert.equal(isYouTubeUrl(''), false);
});

test('loadSettings and saveSettings persist normalized values in storage', async () => {
  const store = {};
  const fakeStorage = {
    async get(keys) {
      const result = {};
      for (const key of keys) {
        if (key in store) result[key] = store[key];
      }
      return result;
    },
    async set(values) {
      Object.assign(store, values);
    },
  };

  const initial = await loadSettings(fakeStorage);
  assert.deepEqual(initial, DEFAULT_SETTINGS);

  const saved = await saveSettings(fakeStorage, {
    apiKey: '  AIzaSyRealKey9999  ',
    originalVolume: 15,
    dubVolume: 140,
  });
  assert.deepEqual(saved, {
    apiKey: 'AIzaSyRealKey9999',
    originalVolume: 15,
    dubVolume: 140,
    speechIsolation: true,
  });

  const reloaded = await loadSettings(fakeStorage);
  assert.deepEqual(reloaded, saved);
});
