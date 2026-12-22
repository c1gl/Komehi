class BiliPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.step = sampleRate / processorOptions.sampleRate;
    this.batchSize = processorOptions.frameSize;
    this.cursor = 0;
    this.pending = new Float32Array(0);
    this.batch = new Float32Array(this.batchSize);
    this.batchOffset = 0;
    this.active = false;
    this.port.onmessage = (event) => {
      if (event.data?.type === 'activate') this.active = true;
      if (event.data?.type === 'deactivate') this.active = false;
      if (event.data?.type === 'flush') {
        this.sendBatch();
        this.port.postMessage({ type: 'flush-complete' });
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (output) output.fill(0);
    if (!this.active || !input?.length) return true;

    const joined = new Float32Array(this.pending.length + input.length);
    joined.set(this.pending);
    joined.set(input, this.pending.length);
    while (this.cursor + 1 < joined.length) {
      const left = Math.floor(this.cursor);
      const fraction = this.cursor - left;
      this.batch[this.batchOffset++] = joined[left] * (1 - fraction) + joined[left + 1] * fraction;
      this.cursor += this.step;
      if (this.batchOffset === this.batch.length) this.sendBatch();
    }
    const consumed = Math.min(joined.length, Math.floor(this.cursor));
    this.pending = joined.slice(consumed);
    this.cursor -= consumed;
    return true;
  }

  sendBatch() {
    if (!this.batchOffset) return;
    const transferable = this.batch.slice(0, this.batchOffset);
    this.port.postMessage({ type: 'pcm', pcm: transferable.buffer }, [transferable.buffer]);
    this.batch = new Float32Array(this.batchSize);
    this.batchOffset = 0;
  }
}

registerProcessor('bili-pcm-capture', BiliPcmCaptureProcessor);
