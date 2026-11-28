import { DEFAULT_SETTINGS, STORAGE_KEYS } from './constants.js';

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(num)));
}

/** Normalize persisted extension settings with safe volume bounds. */
export function normalizeSettings(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const apiKey = typeof source.apiKey === 'string' ? source.apiKey.trim() : DEFAULT_SETTINGS.apiKey;
  return {
    apiKey,
    originalVolume: clampInt(source.originalVolume, 0, 100, DEFAULT_SETTINGS.originalVolume),
    dubVolume: clampInt(source.dubVolume, 0, 200, DEFAULT_SETTINGS.dubVolume),
    speechIsolation:
      typeof source.speechIsolation === 'boolean'
        ? source.speechIsolation
        : DEFAULT_SETTINGS.speechIsolation,
  };
}

/** Validate a user-provided Gemini API key and return a Turkish error when invalid. */
export function validateApiKey(key) {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (!trimmed) {
    return { valid: false, reason: 'Gemini API anahtarı boş olamaz.' };
  }
  if (/\s/.test(trimmed) || trimmed.length < 10) {
    return { valid: false, reason: 'Geçerli bir Gemini API anahtarı girin.' };
  }
  return { valid: true, key: trimmed };
}

/** Check whether a tab URL belongs to YouTube. */
export function isYouTubeUrl(url) {
  if (typeof url !== 'string' || !url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    return parsed.hostname === 'youtube.com' || parsed.hostname.endsWith('.youtube.com');
  } catch {
    return false;
  }
}

export async function loadSettings(storage) {
  const raw = await storage.get(STORAGE_KEYS);
  return normalizeSettings(raw);
}

export async function saveSettings(storage, partial) {
  const current = await loadSettings(storage);
  const next = normalizeSettings({ ...current, ...partial });
  await storage.set(next);
  return next;
}
