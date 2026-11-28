import test from 'node:test';
import assert from 'node:assert/strict';
import { createOffscreenController } from '../extension/src/offscreen/offscreen-controller.js';
import { STATUS } from '../extension/src/shared/constants.js';
import { int16ToBase64 } from '../extension/src/audio/pcm-codec.js';

function createFakeAudioEnv() {
  const nodes = [];
  const tracksStopped = [];

  class FakeGainNode {
    constructor() {
      this.gain = { value: 1 };
      this.connectedTo = [];
    }
    connect(target) {
      this.connectedTo.push(target);
      return target;
    }
    disconnect() {}
  }

  class FakeWorkletNode {
    constructor(_ctx, name) {
      this.name = name;
      this.posted = [];
      this.port = {
        onmessage: null,
        postMessage: (msg, transfer) => {
          this.posted.push({ msg, transfer });
        },
      };
      nodes.push(this);
    }
    connect() {}
    disconnect() {}
  }

  const audioCtx = {
    state: 'running',
    destination: { kind: 'destination' },
    audioWorklet: {
      loaded: [],
      async addModule(url) {
        this.loaded.push(url);
      },
    },
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    },
    createGain() {
      return new FakeGainNode();
    },
    async resume() {},
    async close() {
      this.state = 'closed';
    },
  };

  const stream = {
    getTracks: () => [
      {
        stop() {
          tracksStopped.push(true);
        },
      },
    ],
  };

  return {
    audioCtx,
    FakeWorkletNode,
    nodes,
    stream,
    tracksStopped,
  };
}

test('offscreen-controller routes stream, forwards PCM chunks, updates volumes, and tears down cleanly', async () => {
  const env = createFakeAudioEnv();
  const statuses = [];
  const geminiSent = [];
  let fakeGemini;

  const controller = createOffscreenController({
    getTabAudioStream: async () => env.stream,
    createAudioContext: () => env.audioCtx,
    createWorkletNode: (ctx, name) => new env.FakeWorkletNode(ctx, name),
    workletUrls: {
      capture: 'capture-worklet.js',
      playback: 'playback-worklet.js',
    },
    createGeminiClient: (opts) => {
      fakeGemini = {
        opts,
        connected: false,
        disconnected: false,
        connect() {
          this.connected = true;
          opts.onStatus(STATUS.ACTIVE);
        },
        sendPcmChunk(pcm) {
          geminiSent.push(pcm);
        },
        disconnect() {
          this.disconnected = true;
          opts.onStatus(STATUS.IDLE);
        },
      };
      return fakeGemini;
    },
    onStatus: (payload) => statuses.push(payload),
  });

  await controller.start({
    streamId: 'tab-1',
    tabId: 42,
    settings: { apiKey: 'AIzaTestKey123456', originalVolume: 15, dubVolume: 150 },
  });

  assert.equal(fakeGemini.connected, true);
  assert.equal(statuses.at(-1).status, STATUS.ACTIVE);
  assert.deepEqual(controller.getState(), { status: STATUS.ACTIVE, tabId: 42, error: null });
  assert.equal(controller.getVolumes().originalGain, 0.15);
  assert.equal(controller.getVolumes().dubGain, 1.5);

  const captureNode = env.nodes.find((n) => n.name === 'dub-capture-processor');
  const playbackNode = env.nodes.find((n) => n.name === 'dub-playback-processor');

  // Worklet PCM -> Gemini
  const sampleChunk = new Int16Array([500, -500]);
  captureNode.port.onmessage({ data: { type: 'pcm-chunk', buffer: sampleChunk.buffer } });
  assert.equal(geminiSent.length, 1);
  assert.deepEqual(Array.from(geminiSent[0]), [500, -500]);

  // Gemini audio -> Playback worklet
  const b64 = int16ToBase64(new Int16Array([1000, -1000]));
  fakeGemini.opts.onAudio({ mimeType: 'audio/pcm;rate=24000', data: b64 });
  assert.equal(playbackNode.posted[0].msg.type, 'audio');
  assert.equal(playbackNode.posted[0].msg.sampleRate, 24000);

  // Interruption -> clear playback ring
  fakeGemini.opts.onInterrupted();
  assert.equal(playbackNode.posted.at(-1).msg.type, 'clear');

  // Live volume update
  controller.setVolumes({ originalVolume: 0, dubVolume: 90 });
  assert.equal(controller.getVolumes().originalGain, 0);
  assert.equal(controller.getVolumes().dubGain, 0.9);

  await controller.stop();
  assert.equal(fakeGemini.disconnected, true);
  assert.equal(env.tracksStopped.length, 1);
  assert.equal(env.audioCtx.state, 'closed');
});
