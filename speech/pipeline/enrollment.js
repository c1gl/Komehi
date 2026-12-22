// Loaded only for voice enrollment or target-speaker recognition.
async function loadVoiceSession(assetId, threads = 1) {
  const base = new URL('../models/ort/', self.location.href).href;
  if (!ort.env.wasm.wasmPaths) {
    ort.env.wasm.numThreads = threads;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = {
      wasm: base + 'ort-wasm-simd-threaded.wasm',
      mjs: base + 'ort-wasm-simd-threaded.mjs'
    };
  }
  const bytes = new Uint8Array(await (await getModel(assetId)).arrayBuffer());
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  return session;
}

// 3D-Speaker CAM++ frontend: 25 ms Povey windows, 10 ms hop,
// 80 Kaldi log-mel bins, utterance-level mean normalization.
const camWindow = Float32Array.from({ length: 512 }, (_, i) =>
  i < 400 ? (0.5 - 0.5 * Math.cos(2 * Math.PI * i / 399)) ** 0.85 : 0);
const camFilters = (() => {
  const mel = hz => 1127 * Math.log1p(hz / 700);
  const low = mel(20);
  const step = (mel(8000) - low) / 81;
  const bins = Array.from({ length: 80 }, () => []);
  for (let k = 1; k < 256; k++) {
    const pos = (mel(k * 16000 / 512) - low) / step - 1;
    for (let j = Math.floor(pos); j <= Math.ceil(pos); j++) {
      if (bins[j]) bins[j].push([k, 1 - Math.abs(pos - j)]);
    }
  }
  return bins;
})();

function camFeatures(voice) {
  const frames = 1 + Math.floor((voice.length - 400) / 160);
  if (frames < 1) throw new Error('声纹片段太短');
  const features = new Float32Array(frames * 80);
  const sums = new Float64Array(80);
  const frame = new Float32Array(512);
  const power = new Float32Array(256);
  for (let t = 0; t < frames; t++) {
    frame.set(voice.subarray(t * 160, t * 160 + 400));
    let mean = 0;
    for (let i = 0; i < 400; i++) mean += frame[i] / 400;
    for (let i = 399; i >= 0; i--) {
      frame[i] = frame[i] - mean - 0.97 * (frame[Math.max(0, i - 1)] - mean);
    }
    SpeakerDSP.windowedPower(frame, camWindow, power);
    for (let j = 0; j < 80; j++) {
      let energy = 0;
      for (const [k, weight] of camFilters[j]) energy += power[k] * weight;
      const value = Math.log(Math.max(energy, 1.1920929e-7));
      features[t * 80 + j] = value;
      sums[j] += value;
    }
  }
  for (let i = 0; i < features.length; i++) features[i] -= sums[i % 80] / frames;
  return features;
}

async function encodeTargetSpeaker(voice, session) {
  const features = camFeatures(voice);
  const input = new ort.Tensor('float32', features, [1, features.length / 80, 80]);
  let output;
  try {
    output = await session.run({ [session.inputNames[0]]: input });
    const vector = output[session.outputNames[0]].data;
    if (vector.length !== 192 || !vector.every(Number.isFinite)) throw new Error('CAM++ 声纹无效');
    return Array.from(SpeakerDSP.l2Normalize(vector));
  } finally {
    input.dispose();
    for (const tensor of Object.values(output || {})) tensor.dispose();
  }
}
