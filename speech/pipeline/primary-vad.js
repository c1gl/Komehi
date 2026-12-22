// TEN VAD scores are aligned with 10 ms PCM frames.
function createPrimaryVad({ sampleRate, vadGate, vad }, emit) {
  const samples = (ms) => Math.round(ms * sampleRate / 1000);
  const lead = samples(vadGate.preRollMs);
  const minimum = samples(vad.minSpeechMs);
  const tail = samples(vad.minSilenceMs);
  const maximum = samples(vad.maxSpeechMs);
  const history = [];
  let historyLength = 0;
  let voiced = 0;
  let silent = 0;
  let length = 0;
  const buffer = new Float32Array(maximum);

  function finish() {
    if (length) {
      const end = length - Math.max(0, silent - samples(50));
      emit(buffer.slice(0, end));
    }
    voiced = silent = length = historyLength = 0;
    history.length = 0;
  }

  function push(frame, score) {
    if (!Number.isFinite(score)) throw new Error('目标人声概率无效');
    if (!length) {
      history.push(frame);
      historyLength += frame.length;
      voiced = score >= vadGate.threshold ? voiced + frame.length : 0;
      while (historyLength - history[0].length >= lead + voiced) {
        historyLength -= history.shift().length;
      }
      if (voiced < minimum) return;
      for (const part of history) {
        buffer.set(part, length);
        length += part.length;
      }
      history.length = 0;
      historyLength = 0;
      return;
    }
    if (length + frame.length > maximum) {
      finish();
      return push(frame, score);
    }
    buffer.set(frame, length);
    length += frame.length;
    silent = score < vadGate.releaseThreshold ? silent + frame.length : 0;
    if (silent >= tail || length === maximum) finish();
  }

  return { push, flush: finish };
}
