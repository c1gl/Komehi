async function loadTenVad() {
  const url = new URL('../models/ten-vad/ten_vad.js', self.location.href);
  const { default: create } = await import(url.href);
  return create();
}

// TEN takes 10 ms of PCM16 at a time. Keep the original float PCM for CAM++ and ASR.
async function createTenVad(onFrame, threshold) {
  const wasm = await loadTenVad();
  const hop = 160;
  // One allocation for the handle pointer, probability, flag and PCM16 buffer.
  const ptr = wasm._malloc(12 + hop * 2);
  if (!ptr) throw new Error('TEN VAD 内存分配失败');
  const input = ptr + 12;
  let handle = 0;
  let frame = new Float32Array(hop);
  let used = 0;
  let closed = false;

  function start() {
    wasm.HEAPU32[ptr >> 2] = 0;
    if (wasm._ten_vad_create(ptr, hop, threshold) !== 0 || !wasm.HEAPU32[ptr >> 2]) {
      throw new Error('TEN VAD 初始化失败');
    }
    handle = wasm.HEAPU32[ptr >> 2];
  }

  function processFrame() {
    if (!handle) start();
    const pcm = wasm.HEAP16;
    for (let i = 0; i < hop; i++) {
      pcm[(input >> 1) + i] = Math.max(-32768, Math.min(32767, frame[i] * 32768));
    }
    if (wasm._ten_vad_process(handle, input, hop, ptr + 4, ptr + 8) !== 0) {
      throw new Error('TEN VAD 推理失败');
    }
    const score = wasm.HEAPF32[(ptr + 4) >> 2];
    // The Web build returns -1 on startup. Preserve the frame for pre-roll.
    if (score !== -1 && !(score >= 0 && score <= 1)) throw new Error('TEN VAD 人声概率无效');
    onFrame(used === hop ? frame : frame.slice(0, used), score === -1 ? 0 : score);
    frame = new Float32Array(hop);
    used = 0;
  }

  function reset() {
    if (handle) wasm._ten_vad_destroy(ptr);
    handle = 0;
  }

  try {
    start();
  } catch (error) {
    wasm._free(ptr);
    throw error;
  }
  return {
    push(samples) {
      if (closed) throw new Error('TEN VAD 已释放');
      for (let i = 0; i < samples.length;) {
        const count = Math.min(hop - used, samples.length - i);
        frame.set(samples.subarray(i, i + count), used);
        used += count;
        i += count;
        if (used === hop) processFrame();
      }
    },
    flush() {
      // The unused tail is zero-initialized. Discard recurrent state across reconnects.
      if (used) processFrame();
      reset();
    },
    free() {
      if (closed) return;
      reset();
      wasm._free(ptr);
      used = 0;
      closed = true;
    }
  };
}
