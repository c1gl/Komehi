globalThis.BiliVoiceConfig = Object.freeze({
  sampleRate: 16000,
  frameSize: 512,
  speaker: Object.freeze({
    minSimilarity: 0.35,
    minSegmentMs: 500
  }),
  realtime: Object.freeze({
    speakerThreads: 2,
    maxQueuedMs: 3000,
    resumeMs: 500
  }),
  enrollment: Object.freeze({
    maxFileSeconds: 30,
    windowSeconds: 1.5,
    minSelectedClips: 3,
    maxSelectedClips: 8,
    speechProbability: 0.50,
    minSpeechRatio: 0.55,
    minSimilarity: 0.28,
    maxCandidates: 16
  }),
  vadGate: Object.freeze({
    threshold: 0.4,
    releaseThreshold: 0.4,
    preRollMs: 500
  }),
  vad: Object.freeze({
    minSpeechMs: 250,
    minSilenceMs: 200,
    maxSpeechMs: 7000
  })
});
