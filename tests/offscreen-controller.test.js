import test from 'node:test';
import assert from 'node:assert/strict';
import { createOffscreenController } from '../extension/src/offscreen/offscreen-controller.js';
import { STATUS } from '../extension/src/shared/constants.js';
import { int16ToBase64 } from '../extension/src/audio/pcm-codec.js';

function createFakeAudioEnv() {
  const nodes = [];
  const gains = [];
  const compressors = [];
  const filters = [];
  const tracksStopped = [];

  class FakeGainNode {
    constructor() {
      this.gain = { value: 1 };
      this.connectedTo = [];
      this.disconnected = false;
      gains.push(this);
    }
    connect(target) {
      this.connectedTo.push(target);
      return target;
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  class FakeBiquadFilterNode {
    constructor() {
      this.type = 'lowpass';
      this.frequency = { value: 350 };
      this.Q = { value: 1 };
      this.gain = { value: 0 };
      this.connectedTo = [];
      this.disconnected = false;
      filters.push(this);
    }
    connect(target) {
      this.connectedTo.push(target);
      return target;
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  class FakeCompressorNode {
    constructor() {
      this.threshold = { value: -24 };
      this.knee = { value: 30 };
      this.ratio = { value: 12 };
      this.attack = { value: 0.003 };
      this.release = { value: 0.25 };
      this.connectedTo = [];
      this.disconnected = false;
      compressors.push(this);
    }
    connect(target) {
      this.connectedTo.push(target);
      return target;
    }
    disconnect() {
      this.disconnected = true;
    }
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
    createBiquadFilter() {
      return new FakeBiquadFilterNode();
    },
    createDynamicsCompressor() {
      return new FakeCompressorNode();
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
    gains,
    filters,
    compressors,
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

  // Limiter routes playback gain -> DynamicsCompressor -> destination
  assert.equal(env.compressors.length, 1);
  const limiter = env.compressors[0];
  const dubGain = env.gains[1];
  assert.equal(dubGain.connectedTo[0], limiter);
  assert.equal(limiter.connectedTo[0], env.audioCtx.destination);
  assert.equal(limiter.threshold.value, -4);
  assert.equal(limiter.knee.value, 6);
  assert.equal(limiter.ratio.value, 12);
  assert.equal(limiter.attack.value, 0.003);
  assert.equal(limiter.release.value, 0.15);

  // Speech isolation preprocessing chain: highpass -> presence peaking -> lowpass -> captureNode
  assert.equal(env.filters.length, 3);
  const [hp, presence, lp] = env.filters;
  assert.equal(hp.type, 'highpass');
  assert.equal(hp.frequency.value, 85);
  assert.equal(presence.type, 'peaking');
  assert.equal(presence.frequency.value, 2500);
  assert.equal(presence.gain.value, 3.5);
  assert.equal(lp.type, 'lowpass');
  assert.equal(lp.frequency.value, 7200);
  assert.equal(hp.connectedTo[0], presence);
  assert.equal(presence.connectedTo[0], lp);

  // Live toggle speechIsolation off -> flat/transparent EQ and notifies capture worklet
  controller.setVolumes({ originalVolume: 0, dubVolume: 90, speechIsolation: false });
  assert.equal(hp.frequency.value, 20);
  assert.equal(presence.gain.value, 0);
  assert.equal(lp.frequency.value, 7800);
  const captureNodeCheck = env.nodes.find((n) => n.name === 'dub-capture-processor');
  assert.equal(captureNodeCheck.posted.at(-1).msg.type, 'speech-isolation');
  assert.equal(captureNodeCheck.posted.at(-1).msg.enabled, false);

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
  assert.equal(limiter.disconnected, true);
  assert.equal(env.tracksStopped.length, 1);
  assert.equal(env.audioCtx.state, 'closed');
});

function createSilenceHarness() {
  const env = createFakeAudioEnv();
  const statuses = [];
  const intervals = [];
  let clock = 1_000_000;
  const geminis = [];

  const controller = createOffscreenController({
    getTabAudioStream: async () => env.stream,
    createAudioContext: () => env.audioCtx,
    createWorkletNode: (ctx, name) => new env.FakeWorkletNode(ctx, name),
    workletUrls: { capture: 'c.js', playback: 'p.js' },
    createGeminiClient: (opts) => {
      const g = {
        opts,
        disconnected: false,
        connect() {
          opts.onStatus(STATUS.ACTIVE);
        },
        sendPcmChunk() {},
        disconnect() {
          this.disconnected = true;
          opts.onStatus(STATUS.IDLE);
        },
      };
      geminis.push(g);
      return g;
    },
    onStatus: (payload) => statuses.push(payload),
    now: () => clock,
    setIntervalFn: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      intervals.push(t);
      return t;
    },
    clearIntervalFn: (t) => {
      if (t) t.cleared = true;
    },
  });

  return {
    env,
    controller,
    statuses,
    intervals,
    geminis,
    advance(ms) {
      clock += ms;
    },
    tick() {
      for (const t of intervals) if (!t.cleared) t.fn();
    },
    activeIntervals: () => intervals.filter((t) => !t.cleared),
    captureNode: () => env.nodes.filter((n) => n.name === 'dub-capture-processor').at(-1),
    sendChunk(samples) {
      const pcm = new Int16Array(samples);
      this.captureNode().port.onmessage({ data: { type: 'pcm-chunk', buffer: pcm.buffer } });
    },
  };
}

const START_ARGS = {
  streamId: 'tab-1',
  tabId: 42,
  settings: { apiKey: 'AIzaTestKey123456', originalVolume: 0, dubVolume: 100 },
};

test('offscreen-controller stops itself after 10 silent minutes even when no chunks arrive', async () => {
  const h = createSilenceHarness();
  await h.controller.start(START_ARGS);
  assert.equal(h.activeIntervals().length, 1);
  assert.ok(h.activeIntervals()[0].ms <= 60_000, 'silence must be checked periodically');

  h.advance(9 * 60_000);
  h.tick();
  assert.equal(h.geminis[0].disconnected, false);

  h.advance(60_000);
  h.tick();
  await new Promise((r) => setImmediate(r));

  assert.equal(h.geminis[0].disconnected, true);
  assert.equal(h.env.tracksStopped.length, 1);
  assert.equal(h.activeIntervals().length, 0);
  const last = h.statuses.at(-1);
  assert.equal(last.status, STATUS.ERROR);
  assert.match(last.error, /10 dakikadır sessiz/);
  assert.equal(h.statuses.filter((s) => s.status === STATUS.ERROR).length, 1);
});

test('offscreen-controller resets the silence timer on audible chunks but not on silent ones', async () => {
  const h = createSilenceHarness();
  await h.controller.start(START_ARGS);

  h.advance(8 * 60_000);
  h.sendChunk([0, 3, -5, 10]); // digital silence / gated residue
  h.advance(2 * 60_000);
  h.tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(h.geminis[0].disconnected, true, 'silent chunks must not keep the session alive');

  const h2 = createSilenceHarness();
  await h2.controller.start(START_ARGS);
  h2.advance(8 * 60_000);
  h2.sendChunk([0, 2000, -1500, 0]); // speech
  h2.advance(9 * 60_000);
  h2.tick();
  assert.equal(h2.geminis[0].disconnected, false);
  h2.advance(60_000);
  h2.tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(h2.geminis[0].disconnected, true);
});

test('offscreen-controller clears the silence timer on stop() and restarts the count on start()', async () => {
  const h = createSilenceHarness();
  await h.controller.start(START_ARGS);
  await h.controller.stop();
  assert.equal(h.activeIntervals().length, 0);

  h.advance(30 * 60_000);
  await h.controller.start(START_ARGS);
  assert.equal(h.activeIntervals().length, 1);
  h.advance(5 * 60_000);
  h.tick();
  assert.equal(h.geminis[1].disconnected, false);
  assert.ok(h.statuses.every((s) => s.status !== STATUS.ERROR));
  await h.controller.stop();
});
