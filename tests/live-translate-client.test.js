import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GeminiLiveTranslateClient,
  buildAudioInputMessage,
  buildSetupMessage,
  parseServerMessage,
} from '../extension/src/gemini/live-translate-client.js';
import { STATUS } from '../extension/src/shared/constants.js';
import { base64ToInt16 } from '../extension/src/audio/pcm-codec.js';

function createMockSocketFactory() {
  const sockets = [];
  const factory = (url) => {
    const ws = {
      url,
      readyState: 0, // CONNECTING
      sent: [],
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(payload) {
        this.sent.push(JSON.parse(payload));
      },
      close(code = 1000, reason = '') {
        this.readyState = 3;
        this.onclose?.({ code, reason, wasClean: code === 1000 });
      },
      emitOpen() {
        this.readyState = 1;
        this.onopen?.();
      },
      emitMessage(data) {
        return this.onmessage?.({ data });
      },
      emitClose(code, reason = '') {
        this.readyState = 3;
        this.onclose?.({ code, reason, wasClean: code === 1000 });
      },
    };
    sockets.push(ws);
    return ws;
  };
  return { factory, sockets };
}

test('buildSetupMessage targets gemini-3.5-live-translate-preview in Turkish with compression and resumption', () => {
  const setup = buildSetupMessage({ targetLanguageCode: 'tr', resumptionHandle: 'handle-9' });
  assert.deepEqual(setup, {
    setup: {
      model: 'models/gemini-3.5-live-translate-preview',
      generationConfig: {
        responseModalities: ['AUDIO'],
        translationConfig: {
          targetLanguageCode: 'tr',
          echoTargetLanguage: false,
        },
      },
      contextWindowCompression: {
        slidingWindow: {},
      },
      sessionResumption: {
        handle: 'handle-9',
      },
    },
  });
});

test('buildAudioInputMessage uses realtimeInput.audio with 16kHz PCM mimeType', () => {
  const frame = buildAudioInputMessage('AAAA', 16000);
  assert.deepEqual(frame, {
    realtimeInput: {
      audio: {
        mimeType: 'audio/pcm;rate=16000',
        data: 'AAAA',
      },
    },
  });
});

test('parseServerMessage extracts audio chunks, interrupted flag, resumption handle, and goAway', () => {
  const parsed = parseServerMessage(
    JSON.stringify({
      serverContent: {
        interrupted: true,
        modelTurn: {
          parts: [
            { text: 'ignore' },
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AQID' } },
          ],
        },
      },
      sessionResumptionUpdate: {
        resumable: true,
        newHandle: 'resume-123',
      },
      goAway: {
        timeLeft: '30s',
      },
    }),
  );

  assert.equal(parsed.interrupted, true);
  assert.deepEqual(parsed.audioChunks, [{ mimeType: 'audio/pcm;rate=24000', data: 'AQID' }]);
  assert.equal(parsed.resumptionHandle, 'resume-123');
  assert.equal(parsed.goAwayTimeLeft, '30s');
});

test('GeminiLiveTranslateClient decodes Blob frames, buffers until setupComplete, and handles goAway reconnect', async () => {
  const { factory, sockets } = createMockSocketFactory();
  const statuses = [];
  const audioEvents = [];
  let interruptedCount = 0;

  const client = new GeminiLiveTranslateClient({
    apiKey: 'AIzaTestKey123456',
    wsFactory: factory,
    reconnectDelayMs: 5,
    onStatus: (s) => statuses.push(s),
    onAudio: (chunk) => audioEvents.push(chunk),
    onInterrupted: () => {
      interruptedCount += 1;
    },
  });

  client.connect();
  assert.equal(sockets.length, 1);
  assert.match(sockets[0].url, /v1beta\.GenerativeService\.BidiGenerateContent\?key=AIzaTestKey123456/);
  assert.equal(statuses[0], STATUS.CONNECTING);

  sockets[0].emitOpen();
  assert.equal(sockets[0].sent.length, 1);
  assert.equal(sockets[0].sent[0].setup.model, 'models/gemini-3.5-live-translate-preview');

  // Audio before setupComplete is queued, not sent yet
  client.sendPcmChunk(new Int16Array([1, 2, 3]));
  assert.equal(sockets[0].sent.length, 1);

  // Blob-wrapped setupComplete flushes the queued chunk first
  const setupBlob = { text: async () => JSON.stringify({ setupComplete: {} }) };
  await sockets[0].emitMessage(setupBlob);
  assert.equal(statuses.at(-1), STATUS.ACTIVE);
  assert.equal(sockets[0].sent.length, 2);
  assert.deepEqual(Array.from(base64ToInt16(sockets[0].sent[1].realtimeInput.audio.data)), [1, 2, 3]);

  client.sendPcmChunk(new Int16Array([100, -100]));
  assert.equal(sockets[0].sent.length, 3);
  assert.equal(sockets[0].sent[2].realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');

  // Receive resumption handle + audio + interrupted
  await sockets[0].emitMessage(
    JSON.stringify({
      sessionResumptionUpdate: { resumable: true, newHandle: 'tok-abc' },
      serverContent: {
        interrupted: true,
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'Zm9v' } }] },
      },
    }),
  );
  assert.equal(audioEvents.length, 1);
  assert.equal(interruptedCount, 1);

  // Trigger goAway -> reconnects with handle
  await sockets[0].emitMessage(JSON.stringify({ goAway: { timeLeft: '10s' } }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sockets.length, 2);
  sockets[1].emitOpen();
  assert.equal(sockets[1].sent[0].setup.sessionResumption.handle, 'tok-abc');
  client.disconnect();
});

test('GeminiLiveTranslateClient stops retrying on 1008 invalid key error and reports Turkish error', () => {
  const { factory, sockets } = createMockSocketFactory();
  const errors = [];
  const statuses = [];

  const client = new GeminiLiveTranslateClient({
    apiKey: 'bad-key-12345',
    wsFactory: factory,
    reconnectDelayMs: 5,
    onStatus: (s) => statuses.push(s),
    onError: (msg) => errors.push(msg),
  });

  client.connect();
  sockets[0].emitOpen();
  sockets[0].emitClose(1008, 'API key not valid');

  assert.equal(statuses.at(-1), STATUS.ERROR);
  assert.match(errors[0], /API anahtarı/i);
  assert.equal(sockets.length, 1);
});

function createManualTimers() {
  const scheduled = [];
  return {
    setTimeoutFn(fn, ms) {
      const t = { fn, ms, cleared: false };
      scheduled.push(t);
      return t;
    },
    clearTimeoutFn(t) {
      if (t) t.cleared = true;
    },
    scheduled,
    fireNext() {
      const t = scheduled.find((x) => !x.cleared && !x.fired);
      assert.ok(t, 'expected a pending reconnect timer');
      t.fired = true;
      t.fn();
      return t;
    },
  };
}

const SETUP_COMPLETE = JSON.stringify({ setupComplete: {} });

function audioFramesOf(ws) {
  return ws.sent.filter((m) => m.realtimeInput);
}

test('GeminiLiveTranslateClient retries with exponential backoff (800ms doubling, 10s cap, 6 attempts) before giving up', () => {
  const { factory, sockets } = createMockSocketFactory();
  const timers = createManualTimers();
  const statuses = [];
  const errors = [];
  const client = new GeminiLiveTranslateClient({
    apiKey: 'AIzaTestKey123456',
    wsFactory: factory,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    onStatus: (s) => statuses.push(s),
    onError: (m) => errors.push(m),
  });

  client.connect();
  for (let i = 0; i < 6; i += 1) {
    sockets.at(-1).emitClose(1006);
    assert.equal(errors.length, 0, `attempt ${i + 1} must not be fatal`);
    timers.fireNext();
  }
  assert.deepEqual(
    timers.scheduled.map((t) => t.ms),
    [800, 1600, 3200, 6400, 10000, 10000],
  );
  assert.equal(sockets.length, 7);

  sockets.at(-1).emitClose(1006);
  assert.equal(statuses.at(-1), STATUS.ERROR);
  assert.match(errors[0], /bağlantısı kesildi/i);
  assert.equal(timers.scheduled.length, 6);
});

test('GeminiLiveTranslateClient keeps goAway reconnect short and does not spend the retry budget', async () => {
  const { factory, sockets } = createMockSocketFactory();
  const timers = createManualTimers();
  const errors = [];
  const client = new GeminiLiveTranslateClient({
    apiKey: 'AIzaTestKey123456',
    wsFactory: factory,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    onError: (m) => errors.push(m),
  });

  client.connect();
  sockets[0].emitOpen();
  await sockets[0].emitMessage(SETUP_COMPLETE);
  await sockets[0].emitMessage(JSON.stringify({ goAway: { timeLeft: '10s' } }));
  assert.equal(timers.scheduled.at(-1).ms, 800);
  timers.fireNext();
  assert.equal(sockets.length, 2);

  // The proactive switch used no attempt: the replacement socket still has all 6 retries.
  for (let i = 0; i < 6; i += 1) {
    sockets.at(-1).emitClose(1006);
    assert.equal(errors.length, 0, `retry ${i + 1} after goAway must not be fatal`);
    timers.fireNext();
  }
  assert.deepEqual(
    timers.scheduled.slice(1).map((t) => t.ms),
    [800, 1600, 3200, 6400, 10000, 10000],
  );
  sockets.at(-1).emitClose(1006);
  assert.equal(errors.length, 1);
  client.disconnect();
});

test('GeminiLiveTranslateClient skips a malformed server frame without ending the session', async () => {
  const { factory, sockets } = createMockSocketFactory();
  const statuses = [];
  const errors = [];
  const audio = [];
  const warn = console.warn;
  console.warn = () => {};
  try {
    const client = new GeminiLiveTranslateClient({
      apiKey: 'AIzaTestKey123456',
      wsFactory: factory,
      onStatus: (s) => statuses.push(s),
      onError: (m) => errors.push(m),
      onAudio: (c) => audio.push(c),
    });
    client.connect();
    sockets[0].emitOpen();
    await sockets[0].emitMessage(SETUP_COMPLETE);
    await sockets[0].emitMessage('{not json');
    await sockets[0].emitMessage(
      JSON.stringify({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'Zm9v' } }] },
        },
      }),
    );
    assert.equal(errors.length, 0);
    assert.notEqual(statuses.at(-1), STATUS.ERROR);
    assert.equal(audio.length, 1);
    client.disconnect();
  } finally {
    console.warn = warn;
  }
});

test('GeminiLiveTranslateClient drops a rejected resumption handle (even on 1008) and retries with a fresh session', async () => {
  const { factory, sockets } = createMockSocketFactory();
  const timers = createManualTimers();
  const errors = [];
  const statuses = [];
  const client = new GeminiLiveTranslateClient({
    apiKey: 'AIzaTestKey123456',
    wsFactory: factory,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    onStatus: (s) => statuses.push(s),
    onError: (m) => errors.push(m),
  });

  client.connect();
  sockets[0].emitOpen();
  await sockets[0].emitMessage(SETUP_COMPLETE);
  await sockets[0].emitMessage(
    JSON.stringify({ sessionResumptionUpdate: { resumable: true, newHandle: 'tok-old' } }),
  );
  sockets[0].emitClose(1006); // network drop
  timers.fireNext();

  sockets[1].emitOpen();
  assert.equal(sockets[1].sent[0].setup.sessionResumption.handle, 'tok-old');
  sockets[1].emitClose(1008, 'Session handle expired'); // rejected before setupComplete
  assert.equal(errors.length, 0);
  assert.notEqual(statuses.at(-1), STATUS.ERROR);
  timers.fireNext();

  sockets[2].emitOpen();
  assert.deepEqual(sockets[2].sent[0].setup.sessionResumption, {});

  // Without a handle the auth classification is fatal again.
  sockets[2].emitClose(1008, 'API key not valid');
  assert.equal(statuses.at(-1), STATUS.ERROR);
  assert.match(errors[0], /API anahtarı/i);
});

test('GeminiLiveTranslateClient queues ~3s of PCM while the socket is not ready and flushes it in order', async () => {
  const { factory, sockets } = createMockSocketFactory();
  const timers = createManualTimers();
  const client = new GeminiLiveTranslateClient({
    apiKey: 'AIzaTestKey123456',
    wsFactory: factory,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  const chunk = (marker) => new Int16Array(1024).fill(marker);

  client.connect();
  for (let i = 0; i < 60; i += 1) client.sendPcmChunk(chunk(i));
  sockets[0].emitOpen();
  assert.equal(audioFramesOf(sockets[0]).length, 0);
  await sockets[0].emitMessage(SETUP_COMPLETE);

  const flushed = audioFramesOf(sockets[0]).map((m) => base64ToInt16(m.realtimeInput.audio.data));
  // 16 kHz * 3 s = 48000 samples -> at most 46 chunks of 1024; the oldest are dropped.
  assert.equal(flushed.length, 46);
  assert.deepEqual(
    flushed.map((pcm) => pcm[0]),
    Array.from({ length: 46 }, (_, k) => 14 + k),
  );

  // During a reconnect the chunks wait for the new socket instead of being lost.
  sockets[0].emitClose(1006);
  client.sendPcmChunk(chunk(500));
  client.sendPcmChunk(chunk(501));
  timers.fireNext();
  sockets[1].emitOpen();
  await sockets[1].emitMessage(SETUP_COMPLETE);
  assert.deepEqual(
    audioFramesOf(sockets[1]).map((m) => base64ToInt16(m.realtimeInput.audio.data)[0]),
    [500, 501],
  );

  // Live chunks go straight out once ready.
  client.sendPcmChunk(chunk(502));
  assert.equal(audioFramesOf(sockets[1]).length, 3);
  client.disconnect();
});

test('GeminiLiveTranslateClient.disconnect discards queued PCM', async () => {
  const { factory, sockets } = createMockSocketFactory();
  const client = new GeminiLiveTranslateClient({ apiKey: 'AIzaTestKey123456', wsFactory: factory });

  client.connect();
  client.sendPcmChunk(new Int16Array(1024).fill(7));
  client.sendPcmChunk(new Int16Array(1024).fill(8));
  client.disconnect();
  assert.equal(client.sendPcmChunk(new Int16Array(4)), false);

  client.connect();
  sockets[1].emitOpen();
  await sockets[1].emitMessage(SETUP_COMPLETE);
  assert.equal(audioFramesOf(sockets[1]).length, 0);
  client.disconnect();
});
