async function createSenseVoice(runtime, sampleRate) {
  await installModelFile(runtime, 'asr', 'sense-voice.int8.onnx');
  await installModelFile(runtime, 'tokens', 'tokens.txt');
  const recognizer = new OfflineRecognizer({
    featConfig: { sampleRate, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model: 'sense-voice.int8.onnx',
        language: '',
        useInverseTextNormalization: 1
      },
      tokens: 'tokens.txt',
      numThreads: 1,
      provider: 'cpu',
      debug: 0
    },
    decodingMethod: 'greedy_search'
  }, runtime);

  return function transcribe(samples) {
    const stream = recognizer.createStream();
    try {
      stream.acceptWaveform(sampleRate, samples);
      recognizer.decode(stream);
      return String(recognizer.getResult(stream).text || '').trim();
    } finally {
      stream.free();
    }
  };
}
