importScripts(
  '../voice-config.js',
  '../models/catalog.js',
  '../models/sherpa/loader.js',
  '../models/ort/ort.wasm.min.js',
  '../pipeline/dsp.js',
  '../pipeline/ten-vad.js',
  '../pipeline/enrollment.js',
  '../pipeline/enrollment-quality.js',
  '../pipeline/primary-vad.js',
  '../pipeline/recognition.js'
);

let pipeline;
let closed = false;
let pending = Promise.resolve();

async function initialize(data) {
  if (data.enrolling) {
    pipeline = await createEnrollmentPipeline(BiliVoiceConfig, (progress) => {
      postMessage({ type: 'enrollment-progress', progress });
    });
    postMessage({ type: 'ready' });
    return;
  }
  pipeline = await createRecognitionPipeline(data.embedding, data.threads);
  postMessage({ type: 'ready' });
}

async function handle(data) {
  if (closed) return;
  switch (data.type) {
    case 'initialize':
      await initialize(data);
      break;
    case 'pcm':
      await pipeline.push(new Float32Array(data.pcm), data.discontinuity);
      if (data.waitForProcessing) postMessage({ type: 'processed' });
      break;
    case 'stop':
      const result = await pipeline.flush();
      await pipeline.free();
      closed = true;
      postMessage({ type: 'stopped', result });
      break;
    default:
      throw new Error('未知推理命令');
  }
}

// Serialize recurrent VAD updates and never let
// stop overtake the remaining PCM in the same session.
self.onmessage = ({ data }) => {
  pending = pending.then(() => handle(data)).catch((error) => {
    closed = true;
    postMessage({ type: 'error', error: error.message });
  });
  return pending;
};
