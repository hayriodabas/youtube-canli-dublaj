import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PcmRingBuffer,
  applySoftNoiseGate,
  base64ToInt16,
  downsampleFloat32ToInt16,
  int16ToBase64,
} from '../extension/src/audio/pcm-codec.js';

test('downsampleFloat32ToInt16 downsamples 48kHz to 16kHz preserving length and clamping', () => {
  const input = new Float32Array(480);
  for (let i = 0; i < input.length; i += 1) {
    input[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
  }

  const state = { offset: 0 };
  const { pcm } = downsampleFloat32ToInt16(input, 48000, 16000, state);
  assert.equal(pcm.length, 160);
  assert.ok(pcm instanceof Int16Array);

  const clipped = new Float32Array([2.5, 0, 0, -2.5, 0, 0]);
  const { pcm: clippedPcm } = downsampleFloat32ToInt16(clipped, 48000, 16000);
  assert.equal(clippedPcm[0], 32767);
  assert.equal(clippedPcm[1], -32768);
});

test('downsampleFloat32ToInt16 preserves fractional phase across 44.1kHz chunks', () => {
  const chunkA = new Float32Array(128).fill(0.25);
  const chunkB = new Float32Array(128).fill(0.25);
  const state = { offset: 0 };

  const resA = downsampleFloat32ToInt16(chunkA, 44100, 16000, state);
  const resB = downsampleFloat32ToInt16(chunkB, 44100, 16000, state);

  const total = resA.pcm.length + resB.pcm.length;
  // 256 * (16000 / 44100) = 92.88 samples -> 92 or 93 total
  assert.ok(total === 92 || total === 93, `unexpected resampled length ${total}`);
  assert.ok(Math.abs(resA.pcm[0] - 8192) <= 2);
  assert.ok(Math.abs(resB.pcm[0] - 8192) <= 2);
});

test('int16ToBase64 and base64ToInt16 round-trip signed PCM samples exactly', () => {
  const original = new Int16Array([-32768, -1234, 0, 1234, 32767]);
  const encoded = int16ToBase64(original);
  assert.equal(typeof encoded, 'string');
  const decoded = base64ToInt16(encoded);
  assert.deepEqual(Array.from(decoded), Array.from(original));
});

test('PcmRingBuffer resamples 24kHz PCM to 48kHz output and handles underrun cleanly', () => {
  const ring = new PcmRingBuffer({ sourceRate: 24000, maxBufferSeconds: 2 });
  const ramp = new Int16Array(240);
  for (let i = 0; i < ramp.length; i += 1) {
    ramp[i] = Math.round((i / 240) * 16384);
  }
  ring.pushInt16(ramp);
  assert.equal(ring.bufferedSamples, 240);

  const out = new Float32Array(480);
  const firstRead = ring.readResampled(out, 48000);
  assert.equal(firstRead.underrun, false);
  assert.ok(out[0] >= 0 && out[400] > out[10]);

  const emptyOut = new Float32Array(128).fill(1);
  const secondRead = ring.readResampled(emptyOut, 48000);
  assert.equal(secondRead.underrun, true);
  assert.equal(emptyOut[127], 0);
});

test('PcmRingBuffer drops oldest samples on overflow and clears on flush', () => {
  const ring = new PcmRingBuffer({ sourceRate: 24000, maxBufferSeconds: 0.05 }); // max 1200 samples
  ring.pushInt16(new Int16Array(1000).fill(1000));
  ring.pushInt16(new Int16Array(500).fill(2000));

  assert.equal(ring.bufferedSamples, 1200);
  ring.clear();
  assert.equal(ring.bufferedSamples, 0);
});

test('applySoftNoiseGate suppresses low background noise floor while keeping speech intact', () => {
  const quietNoise = new Float32Array(128).fill(0.002);
  const gatedNoise = applySoftNoiseGate(quietNoise, 0.008);
  assert.ok(Math.abs(gatedNoise[0]) < 0.0005, 'low background noise should be heavily attenuated');

  const speech = new Float32Array(128).fill(0.25);
  const gatedSpeech = applySoftNoiseGate(speech, 0.008);
  assert.equal(gatedSpeech[0], 0.25);
});
