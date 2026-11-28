import test from 'node:test';
import assert from 'node:assert/strict';

function installWorkletGlobals() {
  const registry = new Map();
  globalThis.sampleRate = 48000;
  globalThis.AudioWorkletProcessor = class {
    constructor() {
      this.posted = [];
      this.port = {
        onmessage: null,
        postMessage: (msg, transfer) => {
          this.posted.push({ msg, transfer });
        },
      };
    }
  };
  globalThis.registerProcessor = (name, ctor) => {
    registry.set(name, ctor);
  };
  return registry;
}

test('capture-worklet batches 16kHz PCM chunks and flushes trailing samples', async () => {
  const registry = installWorkletGlobals();
  await import(`../extension/src/audio/capture-worklet.js?v=${Date.now()}`);
  const CaptureProcessor = registry.get('dub-capture-processor');
  assert.ok(CaptureProcessor);

  const processor = new CaptureProcessor({ processorOptions: { batchSize: 160 } });
  const frame = new Float32Array(128).fill(0.5);

  // 480 samples at 48kHz -> 160 samples at 16kHz -> triggers 1 posted chunk after 4 frames (512 samples -> 170)
  for (let i = 0; i < 4; i += 1) {
    const keepAlive = processor.process([[frame]], [[]]);
    assert.equal(keepAlive, true);
  }

  assert.equal(processor.posted.length, 1);
  const chunk = new Int16Array(processor.posted[0].msg.buffer);
  assert.equal(chunk.length, 160);
  assert.ok(Math.abs(chunk[0] - 16384) <= 2);

  processor.port.onmessage({ data: { type: 'flush' } });
  assert.equal(processor.posted.length, 2);
});

test('playback-worklet plays queued 24kHz audio across stereo channels and clears on command', async () => {
  const registry = installWorkletGlobals();
  await import(`../extension/src/audio/playback-worklet.js?v=${Date.now()}`);
  const PlaybackProcessor = registry.get('dub-playback-processor');
  assert.ok(PlaybackProcessor);

  const processor = new PlaybackProcessor();
  const pcm = new Int16Array(240).fill(16384);
  processor.port.onmessage({ data: { type: 'audio', buffer: pcm.buffer, sampleRate: 24000 } });

  const left = new Float32Array(128);
  const right = new Float32Array(128);
  assert.equal(processor.process([[]], [[left, right]]), true);
  assert.ok(Math.abs(left[10] - 0.5) < 0.01);
  assert.equal(left[10], right[10]);

  processor.port.onmessage({ data: { type: 'clear' } });
  const afterClear = new Float32Array(128).fill(1);
  processor.process([[]], [[afterClear]]);
  assert.equal(afterClear[0], 0);
});
