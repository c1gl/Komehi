async function createRecognitionPipeline(embedding, threads, config = BiliVoiceConfig) {
  const asr = new Worker(new URL('asr-worker.js', self.location.href));
  let inFlight = 0;
  let wake;
  let failure;
  async function waitUntil(maximum) {
    while (!failure && inFlight > maximum) {
      await new Promise(resolve => { wake = resolve; });
    }
    if (failure) throw failure;
  }
  function fail(error) {
    if (failure) return;
    failure = error;
    wake?.();
    asr.terminate();
  }
  asr.onerror = event => fail(new Error(event.message || '语音转写线程异常'));
  asr.onmessage = ({ data }) => {
    if (data.type === 'error') return fail(new Error(data.error));
    if (data.text) {
      postMessage({ type: 'transcript', transcript: { text: data.text, timestamp: Date.now() } });
    }
    inFlight--;
    wake?.();
  };

  const segments = [];
  const detector = createPrimaryVad(config, segment => segments.push(segment));
  inFlight = 1;
  const [vad, encoder] = await Promise.all([
    createTenVad(detector.push, config.vadGate.threshold),
    loadVoiceSession('camp', threads),
    waitUntil(0)
  ]);

  async function verifySegments() {
    while (segments.length) {
      const segment = segments.shift();
      if (segment.length < config.sampleRate * config.speaker.minSegmentMs / 1000) continue;
      const vector = await encodeTargetSpeaker(segment, encoder);
      const similarity = vector.reduce((sum, x, i) => sum + x * embedding[i], 0);
      if (!Number.isFinite(similarity) || similarity < config.speaker.minSimilarity) continue;
      if (failure) throw failure;
      inFlight++;
      asr.postMessage(segment.buffer, [segment.buffer]);
      if (inFlight > 1) await waitUntil(1);
    }
  }

  async function finishSegment() {
    await vad.flush();
    detector.flush();
    await verifySegments();
  }

  return {
    async push(samples, discontinuity) {
      if (failure) throw failure;
      if (discontinuity) await finishSegment();
      await vad.push(samples);
      await verifySegments();
    },
    async flush() {
      await finishSegment();
      await waitUntil(0);
    },
    async free() {
      asr.terminate();
      await Promise.all([vad.free(), encoder.release()]);
    }
  };
}
