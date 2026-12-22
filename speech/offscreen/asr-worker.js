importScripts(
  '../voice-config.js',
  '../models/sherpa/runtime/assets/sherpa-onnx-wasm-web.js',
  '../models/sherpa/runtime/assets/sherpa-onnx-asr.js',
  '../models/catalog.js',
  '../models/sherpa/loader.js',
  '../asr/sensevoice.js'
);

// One recognizer per live room. Only completed utterances cross this boundary.
async function initializeAsr() {
  const runtime = await loadSherpaRuntime();
  const transcribe = await createSenseVoice(runtime, BiliVoiceConfig.sampleRate);
  self.onmessage = ({ data }) => {
    try {
      const text = transcribe(new Float32Array(data));
      postMessage({ type: 'decoded', text });
    } catch (error) {
      postMessage({ type: 'error', error: error.message });
    }
  };
  postMessage({ type: 'ready' });
}

initializeAsr().catch(error => postMessage({ type: 'error', error: error.message }));
