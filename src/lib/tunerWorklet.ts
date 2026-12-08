export const TUNER_BUFFER_SIZE = 4096;
export const TUNER_HOP_SIZE = 1024;

const WORKLET_SOURCE = `
class TunerRingBufferProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bufferSize = ${TUNER_BUFFER_SIZE};
    this.hopSize = ${TUNER_HOP_SIZE};
    this.ring = new Float32Array(this.bufferSize);
    this.writeIndex = 0;
    this.samplesSinceEmit = 0;
    this.filled = false;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }

    const channel = input[0];
    if (!channel) {
      return true;
    }

    for (let i = 0; i < channel.length; i++) {
      this.ring[this.writeIndex] = channel[i];
      this.writeIndex++;
      if (this.writeIndex >= this.bufferSize) {
        this.writeIndex = 0;
        this.filled = true;
      }

      this.samplesSinceEmit++;
      if (this.filled && this.samplesSinceEmit >= this.hopSize) {
        this.samplesSinceEmit = 0;
        const windowBuf = new Float32Array(this.bufferSize);
        const tailLen = this.bufferSize - this.writeIndex;
        windowBuf.set(this.ring.subarray(this.writeIndex), 0);
        if (this.writeIndex > 0) {
          windowBuf.set(this.ring.subarray(0, this.writeIndex), tailLen);
        }
        this.port.postMessage(windowBuf, [windowBuf.buffer]);
      }
    }

    return true;
  }
}

registerProcessor('tuner-ring-processor', TunerRingBufferProcessor);
`;

/**
 * Creates a Blob URL for the AudioWorklet ring-buffer processor.
 * Caller should revoke the URL after addModule() completes.
 */
export function createTunerWorkletUrl(): string {
  const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
  return URL.createObjectURL(blob);
}
