// Evaluate overlapping windows every 250 ms. Retain only the best
// non-overlapping examples, so a long recording never needs a full PCM buffer.
async function createEnrollmentPipeline({ sampleRate, enrollment: config }, onProgress) {
  const { minSelectedClips, maxSelectedClips, windowSeconds } = config;
  const windowFrames = Math.round(windowSeconds * 100);
  const windowSamples = windowFrames * (sampleRate / 100);
  const frames = [];
  const candidates = [];
  let count = 0;
  let speechFrames = 0;
  let distorted = false;

  function inspect(clean, probability) {
    if (clean.length !== 160 || !Number.isFinite(probability)) return;
    let power = 0;
    let clipped = 0;
    for (const sample of clean) {
      power += sample * sample;
      if (Math.abs(sample) >= 0.995) clipped++;
    }
    const speech = probability >= config.speechProbability && power / clean.length > 1e-7;
    if (speech) speechFrames++;
    frames.push({ clean, probability, clipped, speech });
    if (frames.length > windowFrames) frames.shift();
    count++;
    if (frames.length === windowFrames && count % 25 === 0) rankWindow();
    if (count % 100 === 0) {
      onProgress({ seconds: count / 100, voiced: speechFrames / 100, candidates: candidates.length });
    }
  }

  function rankWindow() {
    let voiced = 0, confidence = 0, clipped = 0;
    for (const frame of frames) {
      clipped += frame.clipped;
      // Music between words should not count against speech clarity.
      if (!frame.speech) continue;
      voiced++;
      confidence += frame.probability;
    }
    if (voiced < windowFrames * config.minSpeechRatio) return;
    if (clipped > windowSamples * 0.01) {
      distorted = true;
      return;
    }
    const score = (voiced + confidence) / windowFrames;
    const overlaps = candidates.filter(item => count - item.end < windowFrames);
    if (overlaps.some(item => item.score >= score)) return;
    if (!overlaps.length && candidates.length === config.maxCandidates && score <= candidates.at(-1).score) return;
    for (const item of overlaps) candidates.splice(candidates.indexOf(item), 1);
    const audio = new Float32Array(windowSamples);
    frames.forEach(({ clean }, i) => audio.set(clean, i * clean.length));
    candidates.push({ audio, score, end: count });
    candidates.sort((a, b) => b.score - a.score);
    if (candidates.length > config.maxCandidates) candidates.pop();
  }

  async function select() {
    if (!speechFrames) throw new Error('未检测到清晰人声，请选择有主播独白的音频');
    if (candidates.length < minSelectedClips) {
      throw new Error(distorted ? '录音失真或背景干扰过强，请换一段清晰独白'
        : '仅找到 ' + candidates.length + ' 个清晰片段，至少需要 ' + minSelectedClips + ' 个，请选择更多主播独白');
    }
    const encoder = await loadVoiceSession('camp');
    try {
      for (const item of candidates) item.vector = await encodeTargetSpeaker(item.audio, encoder);
      const similarity = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
      // A short interjection need not match every other phrase. Prefer a
      // representative clip with strong matches over a majority of all clips.
      const groups = candidates.map(anchor => {
        const matches = candidates.filter(item => item !== anchor)
          .map(item => ({ item, sim: similarity(anchor.vector, item.vector) }))
          .filter(match => match.sim >= config.minSimilarity)
          .sort((a, b) => b.sim - a.sim || b.item.score - a.item.score);
        return {
          clips: [anchor, ...matches.map(match => match.item)],
          support: matches.reduce((sum, match) => sum + match.sim, 0)
        };
      }).sort((a, b) => b.support - a.support);
      const best = groups[0];
      if (best.clips.length < minSelectedClips) {
        throw new Error('找到 ' + candidates.length + ' 个清晰片段，但声纹一致的片段不足 ' + minSelectedClips + ' 个，请换一段主播独白');
      }
      const rival = groups.find(group => group.clips.every(item => !best.clips.includes(item)));
      if (rival && rival.support >= best.support * 0.85) {
        throw new Error('检测到两组不同的声纹，难以确定主播，请选择单人说话的片段');
      }
      // Start with the longest consistent selection. Drop the weakest match on each retry.
      for (let n = Math.min(maxSelectedClips, best.clips.length); n >= minSelectedClips; n--) {
        const selected = best.clips.slice(0, n).sort((a, b) => a.end - b.end);
        const voice = new Float32Array(n * windowSamples);
        selected.forEach((item, i) => voice.set(item.audio, i * windowSamples));
        const embedding = await encodeTargetSpeaker(voice, encoder);
        if (selected.every(item => similarity(item.vector, embedding) >= config.minSimilarity)) {
          return { embedding, seconds: voice.length / sampleRate };
        }
      }
      throw new Error('合成声纹不稳定，请重新录入清晰的主播独白');
    } finally {
      await encoder.release();
    }
  }

  const vad = await createTenVad(inspect, config.speechProbability);
  return {
    push: vad.push,
    async flush() {
      await vad.flush();
      return select();
    },
    free: vad.free
  };
}
