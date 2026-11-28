import { PcmRingBuffer } from './pcm-codec.js';

class DubPlaybackProcessor extends AudioWorkletProcessor {
  constructor(options = {}) {
    super();
    const opts = options.processorOptions || {};
    this._ring = new PcmRingBuffer({
      sourceRate: opts.sourceSampleRate || 24000,
      maxBufferSeconds: opts.maxBufferSeconds || 8,
    });
    this._scratch = new Float32Array(128);

    this.port.onmessage = (event) => {
      const msg = event?.data;
      if (!msg) return;
      if (msg.type === 'clear') {
        this._ring.clear();
      } else if (msg.type === 'audio' && msg.buffer) {
        if (msg.sampleRate && msg.sampleRate !== this._ring.sourceRate) {
          this._ring.sourceRate = msg.sampleRate;
        }
        this._ring.pushInt16(new Int16Array(msg.buffer));
      }
    };
  }

  process(_inputs, outputs) {
    const outputChannels = outputs?.[0];
    if (!outputChannels || outputChannels.length === 0) {
      return true;
    }

    const frames = outputChannels[0].length;
    if (this._scratch.length !== frames) {
      this._scratch = new Float32Array(frames);
    }

    this._ring.readResampled(this._scratch, sampleRate);
    for (let ch = 0; ch < outputChannels.length; ch += 1) {
      outputChannels[ch].set(this._scratch);
    }
    return true;
  }
}

registerProcessor('dub-playback-processor', DubPlaybackProcessor);
