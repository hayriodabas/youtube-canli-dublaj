/** Mix multi-channel AudioWorklet inputs into a single mono Float32Array. */
export function mixChannelsToMono(channels) {
  if (!channels || channels.length === 0 || !channels[0]) {
    return new Float32Array(0);
  }
  if (channels.length === 1) {
    return channels[0];
  }
  const length = channels[0].length;
  const mono = new Float32Array(length);
  const count = channels.length;
  for (let i = 0; i < length; i += 1) {
    let sum = 0;
    for (let ch = 0; ch < count; ch += 1) {
      sum += channels[ch][i] || 0;
    }
    mono[i] = sum / count;
  }
  return mono;
}

/** Softly attenuate very quiet steady background noise below threshold while keeping speech untouched. */
export function applySoftNoiseGate(monoFloat32, threshold = 0.008) {
  const len = monoFloat32 ? monoFloat32.length : 0;
  if (len === 0 || threshold <= 0) {
    return monoFloat32;
  }

  let sumSq = 0;
  for (let i = 0; i < len; i += 1) {
    const s = monoFloat32[i];
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / len);
  if (rms >= threshold) {
    return monoFloat32;
  }

  const ratio = rms / threshold;
  const gain = ratio * ratio;
  const out = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    out[i] = monoFloat32[i] * gain;
  }
  return out;
}

/** Downsample mono Float32 samples into signed 16-bit PCM using fractional phase state. */
export function downsampleFloat32ToInt16(
  float32Input,
  sourceRate,
  targetRate,
  resamplerState = { offset: 0 },
) {
  const len = float32Input ? float32Input.length : 0;
  if (len === 0) {
    return { pcm: new Int16Array(0), offset: resamplerState.offset };
  }

  const step = sourceRate / targetRate;
  let pos = Number.isFinite(resamplerState.offset) ? resamplerState.offset : 0;
  const estimatedCount = pos < len ? Math.ceil((len - pos) / step) : 0;
  const pcm = new Int16Array(estimatedCount);

  let outIndex = 0;
  while (pos < len) {
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = float32Input[idx];
    const s1 = idx + 1 < len ? float32Input[idx + 1] : s0;
    const interpolated = s0 + (s1 - s0) * frac;
    const clamped = Math.max(-1, Math.min(1, interpolated));
    pcm[outIndex] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    outIndex += 1;
    pos += step;
  }

  resamplerState.offset = pos - len;
  return {
    pcm: outIndex === pcm.length ? pcm : pcm.subarray(0, outIndex),
    offset: resamplerState.offset,
  };
}

/** Encode an Int16Array view to base64 without exceeding call stack limits. */
export function int16ToBase64(int16Array) {
  const bytes = new Uint8Array(int16Array.buffer, int16Array.byteOffset, int16Array.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/** Decode a base64-encoded little-endian 16-bit PCM payload into an Int16Array. */
export function base64ToInt16(base64String) {
  const binary = atob(base64String);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const usableLength = bytes.length - (bytes.length % 2);
  return new Int16Array(bytes.buffer, 0, usableLength / 2);
}

/** Zero-allocation circular buffer resampling 24 kHz mono PCM to AudioContext sampleRate. */
export class PcmRingBuffer {
  constructor({ sourceRate = 24000, maxBufferSeconds = 8 } = {}) {
    this.sourceRate = sourceRate;
    this.maxSamples = Math.max(1, Math.round(sourceRate * maxBufferSeconds));
    this._buffer = new Float32Array(this.maxSamples);
    this._readIndex = 0;
    this._writeIndex = 0;
    this._count = 0;
    this._phase = 0;
  }

  get bufferedSamples() {
    return this._count;
  }

  get bufferedSeconds() {
    return this._count / this.sourceRate;
  }

  clear() {
    this._readIndex = 0;
    this._writeIndex = 0;
    this._count = 0;
    this._phase = 0;
  }

  _advance(steps) {
    const drop = Math.min(steps, this._count);
    this._readIndex = (this._readIndex + drop) % this.maxSamples;
    this._count -= drop;
  }

  _peek(offset) {
    return this._buffer[(this._readIndex + offset) % this.maxSamples];
  }

  pushInt16(int16Array) {
    if (!int16Array || int16Array.length === 0) {
      return;
    }

    let start = 0;
    let length = int16Array.length;
    if (length >= this.maxSamples) {
      this.clear();
      start = length - this.maxSamples;
      length = this.maxSamples;
    } else if (this._count + length > this.maxSamples) {
      this._advance(this._count + length - this.maxSamples);
      this._phase = 0;
    }

    for (let i = 0; i < length; i += 1) {
      this._buffer[this._writeIndex] = int16Array[start + i] / 32768;
      this._writeIndex = (this._writeIndex + 1) % this.maxSamples;
    }
    this._count += length;
  }

  readResampled(outputFloat32, targetRate) {
    const len = outputFloat32.length;
    if (this._count === 0) {
      outputFloat32.fill(0);
      return { written: 0, underrun: true };
    }

    const step = this.sourceRate / targetRate;
    for (let i = 0; i < len; i += 1) {
      if (this._count === 0) {
        outputFloat32.fill(0, i);
        this._phase = 0;
        return { written: i, underrun: true };
      }

      const s0 = this._peek(0);
      const s1 = this._count > 1 ? this._peek(1) : s0;
      outputFloat32[i] = s0 + (s1 - s0) * this._phase;

      this._phase += step;
      if (this._phase >= 1) {
        const whole = Math.floor(this._phase);
        this._advance(whole);
        this._phase -= whole;
      }
    }

    return { written: len, underrun: false };
  }
}
