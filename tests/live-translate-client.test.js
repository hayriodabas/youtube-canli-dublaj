import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GeminiLiveTranslateClient,
  buildAudioInputMessage,
  buildSetupMessage,
  parseServerMessage,
} from '../extension/src/gemini/live-translate-client.js';
import { STATUS } from '../extension/src/shared/constants.js';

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

  // Audio before setupComplete should not be sent
  client.sendPcmChunk(new Int16Array([1, 2, 3]));
  assert.equal(sockets[0].sent.length, 1);

  // Blob-wrapped setupComplete
  const setupBlob = { text: async () => JSON.stringify({ setupComplete: {} }) };
  await sockets[0].emitMessage(setupBlob);
  assert.equal(statuses.at(-1), STATUS.ACTIVE);

  client.sendPcmChunk(new Int16Array([100, -100]));
  assert.equal(sockets[0].sent.length, 2);
  assert.equal(sockets[0].sent[1].realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');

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
