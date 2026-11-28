# YouTube Canlı Türkçe Dublaj Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a zero-build Manifest V3 Chrome extension that captures live YouTube tab audio, streams 16 kHz PCM to `gemini-3.5-live-translate-preview` over WebSocket, and plays back real-time 24 kHz Turkish dubbed audio with adjustable original/dubbing volume mixing and a YouTube player status badge.

**Architecture:** Vanilla ES module Chrome MV3 extension inside `extension/` using `tabCapture` + `offscreen` document + two `AudioWorklet` processors + raw WebSocket client (`v1beta` `BidiGenerateContent`) with `contextWindowCompression` and `sessionResumption`. Pure logic modules are decoupled from Chrome DOM/API globals and covered by Node 22 built-in unit tests under `tests/`.

**Tech Stack:** Chrome Extension Manifest V3, Vanilla JavaScript (ES Modules), Web Audio API (`AudioWorklet`), WebSocket (`v1beta`), Node.js v22 (`node --test`).

**Spec:** `docs/superpowers/specs/2026-11-29-youtube-canli-dublaj-design.md`

## Global Constraints

- Zero build step required inside `extension/` (plain ES modules loadable directly via Chrome "Load unpacked").
- No secrets or API keys hardcoded; API key stored only in `chrome.storage.local`.
- User-facing UI text and error messages must be in plain, everyday Turkish.
- Every behavior module follows TDD: failing test first, minimal implementation, passing test verification.

---

### Task 1: Shared Constants & Settings Store
- **Files:** `extension/src/shared/constants.js`, `extension/src/shared/settings.js`, `tests/settings.test.js`
- **Interfaces:** `normalizeSettings(raw)`, `validateApiKey(key)`, `isYouTubeUrl(url)`, `STATUS`, `MSG`, `GEMINI_CONFIG`
- [ ] Write failing tests for defaults, volume clamping (`0..100` original, `0..200` dub), preset helpers, YouTube URL detection, and API key validation.
- [ ] Run `node --test tests/settings.test.js` and verify RED.
- [ ] Implement `constants.js` and `settings.js`.
- [ ] Verify GREEN.

### Task 2: PCM Audio Codec & Resampling Ring Buffer + Worklets
- **Files:** `extension/src/audio/pcm-codec.js`, `extension/src/audio/capture-worklet.js`, `extension/src/audio/playback-worklet.js`, `tests/pcm-codec.test.js`, `tests/audio-worklets.test.js`
- **Interfaces:** `downsampleFloat32ToInt16(input, sourceRate, targetRate, state)`, `int16ToBase64(int16Array)`, `base64ToInt16(base64)`, `PcmRingBuffer` (`pushInt16`, `readResampled`, `clear`, `bufferedSeconds`)
- [ ] Write failing tests for downsampling ratios (`48000 -> 16000`, `44100 -> 16000`), base64 roundtrip, ring buffer resampling (`24000 -> 48000`), overflow drop-oldest cap, and clear/flush.
- [ ] Write failing tests for `capture-worklet.js` (1024-sample batch posting) and `playback-worklet.js` (`audio`/`clear` port messages + underrun silence).
- [ ] Verify RED.
- [ ] Implement `pcm-codec.js`, `capture-worklet.js`, `playback-worklet.js`.
- [ ] Verify GREEN.

### Task 3: Gemini 3.5 Live Translate WebSocket Client
- **Files:** `extension/src/gemini/live-translate-client.js`, `tests/live-translate-client.test.js`
- **Interfaces:** `buildSetupMessage({ targetLanguageCode, resumptionHandle })`, `buildAudioInputMessage(base64Pcm)`, `parseServerMessage(rawJson)`, `GeminiLiveTranslateClient`
- [ ] Write failing tests for setup frame structure (`models/gemini-3.5-live-translate-preview`, `translationConfig.targetLanguageCode: "tr"`, `contextWindowCompression.slidingWindow`, `sessionResumption`), audio chunk frame (`realtimeInput.audio`), parsing `inlineData` audio + `sessionResumptionUpdate` + `goAway` + `interrupted`, auth failure non-retry, and automatic `goAway`/drop reconnect with handle.
- [ ] Verify RED.
- [ ] Implement `live-translate-client.js`.
- [ ] Verify GREEN.

### Task 4: Background Session Controller & Service Worker
- **Files:** `extension/src/background/session-controller.js`, `extension/src/background/service-worker.js`, `tests/session-controller.test.js`
- **Interfaces:** `createSessionController(deps)` (`startForTab`, `stop`, `toggleForTab`, `handleTabRemoved`, `handleOffscreenEvent`, `updateVolumes`, `getState`)
- [ ] Write failing tests for start/stop lifecycle, rejecting non-YouTube URLs, missing API key handling, single-active-tab replacement, tab removal cleanup, and badge status broadcasting.
- [ ] Verify RED.
- [ ] Implement `session-controller.js` and `service-worker.js`.
- [ ] Verify GREEN.

### Task 5: Offscreen Audio Pipeline Controller & DOM Entry
- **Files:** `extension/src/offscreen/offscreen-controller.js`, `extension/src/offscreen/offscreen.js`, `extension/src/offscreen/offscreen.html`, `tests/offscreen-controller.test.js`
- **Interfaces:** `createOffscreenController(deps)` (`start`, `stop`, `setVolumes`, `getState`)
- [ ] Write failing tests for routing tab stream to original GainNode (`0..1`) and capture worklet, forwarding PCM chunks to Gemini client, feeding decoded PCM to playback worklet, flushing on `interrupted`, updating live gain values, and full teardown on `stop`.
- [ ] Verify RED.
- [ ] Implement `offscreen-controller.js`, `offscreen.js`, `offscreen.html`.
- [ ] Verify GREEN.

### Task 6: Popup UI Controller, YouTube Badge View & Manifest/Icons
- **Files:** `extension/src/popup/popup-controller.js`, `extension/src/popup/popup.js`, `extension/src/popup/popup.html`, `extension/src/popup/popup.css`, `extension/src/content/badge-view.js`, `extension/src/content/youtube-badge.js`, `extension/manifest.json`, `extension/icons/*`, `tests/popup-controller.test.js`, `tests/badge-view.test.js`, `tests/manifest.test.js`
- [ ] Write failing tests for popup state transitions, preset buttons (`%0` / `%15`), API key save/masking, badge DOM rendering/removal/muted-video warning, and `manifest.json` MV3 compliance + referenced file existence.
- [ ] Verify RED.
- [ ] Implement all remaining components and generate PNG icons.
- [ ] Run full test suite `npm test` and Chrome headless/syntax checks to verify GREEN.
