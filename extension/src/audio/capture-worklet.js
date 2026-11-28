import { applySoftNoiseGate, downsampleFloat32ToInt16, mixChannelsToMono } from './pcm-codec.js';

const DEFAULT_BATCH_SIZE = 1024;
const TARGET_SAMPLE_RATE = 16000;

class DubCaptureProcessor extends AudioWorkletProcessor {
  constructor(options = {}) {
    super();
    const opts = options.processorOptions || {};
    this._targetRate = opts.targetSampleRate || TARGET_SAMPLE_RATE;
    this._batchSize = opts.batchSize || DEFAULT_BATCH_SIZE;
    this._speechIsolation = opts.speechIsolation !== false;
    this._resamplerState = { offset: 0 };
    this._pending = new Int16Array(this._batchSize);
    this._pendingCount = 0;

    this.port.onmessage = (event) => {
      const msg = event?.data;
      if (msg?.type === 'flush') {
        this._flushPending();
      } else if (msg?.type === 'speech-isolation') {
        this._speechIsolation = Boolean(msg.enabled);
      }
    };
  }

  _emitChunk(chunk) {
    const copy = new Int16Array(chunk);
    this.port.postMessage({ type: 'pcm-chunk', buffer: copy.buffer }, [copy.buffer]);
  }

  _flushPending() {
    if (this._pendingCount > 0) {
      this._emitChunk(this._pending.subarray(0, this._pendingCount));
      this._pendingCount = 0;
    }
  }

  process(inputs) {
    const channels = inputs?.[0];
    if (!channels || channels.length === 0) {
      return true;
    }

    const monoRaw = mixChannelsToMono(channels);
    const mono = this._speechIsolation ? applySoftNoiseGate(monoRaw) : monoRaw;
    const { pcm } = downsampleFloat32ToInt16(
      mono,
      sampleRate,
      this._targetRate,
      this._resamplerState,
    );

    let offset = 0;
    while (offset < pcm.length) {
      const space = this._batchSize - this._pendingCount;
      const take = Math.min(space, pcm.length - offset);
      this._pending.set(pcm.subarray(offset, offset + take), this._pendingCount);
      this._pendingCount += take;
      offset += take;

      if (this._pendingCount === this._batchSize) {
        this._emitChunk(this._pending);
        this._pendingCount = 0;
      }
    }

    return true;
  }
}

registerProcessor('dub-capture-processor', DubCaptureProcessor);
