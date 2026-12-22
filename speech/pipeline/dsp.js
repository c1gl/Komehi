// Adapted from saynaai/doom-v1 doom_wasm.js, copyright 2026 Tigran Bayburtsyan.
// Apache-2.0. Changes: forward power spectrum and normalization only. See dsp.LICENSE.
globalThis.SpeakerDSP = (() => {
  const N_FFT = 512;

  // --- Precomputed 512-point radix-2 FFT tables ---
  const BITREV = new Uint16Array(N_FFT);
  const TW_COS = new Float32Array(N_FFT / 2);
  const TW_SIN = new Float32Array(N_FFT / 2);
  (() => {
    for (let i = 0; i < N_FFT; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < 9; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      BITREV[i] = r;
    }
    for (let k = 0; k < N_FFT / 2; k++) {
      const ang = (2 * Math.PI * k) / N_FFT;
      TW_COS[k] = Math.cos(ang);
      TW_SIN[k] = Math.sin(ang);
    }
  })();

  const _fftRe = new Float32Array(N_FFT);
  const _fftIm = new Float32Array(N_FFT);

  function fft512InPlace(re, im) {
    for (let i = 0; i < N_FFT; i++) {
      const j = BITREV[i];
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= N_FFT; len <<= 1) {
      const half = len >> 1;
      const step = N_FFT / len;
      for (let i = 0; i < N_FFT; i += len) {
        for (let j = 0; j < half; j++) {
          const idx = j * step;
          const wr = TW_COS[idx];
          const wi = -TW_SIN[idx];
          const u = i + j;
          const v = u + half;
          const tr = wr * re[v] - wi * im[v];
          const ti = wr * im[v] + wi * re[v];
          re[v] = re[u] - tr;
          im[v] = im[u] - ti;
          re[u] += tr;
          im[u] += ti;
        }
      }
    }
  }

  function windowedPower(signal, win, power) {
    for (let i = 0; i < N_FFT; i++) {
      _fftRe[i] = signal[i] * win[i];
      _fftIm[i] = 0;
    }
    fft512InPlace(_fftRe, _fftIm);
    for (let k = 0; k < power.length; k++) {
      power[k] = _fftRe[k] ** 2 + _fftIm[k] ** 2;
    }
  }

  function l2Normalize(vec) {
    let sumSq = 0.0;
    for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
    const inv = 1.0 / (Math.sqrt(sumSq) + 1e-8);
    const out = new Float32Array(vec.length);
    for (let i = 0; i < vec.length; i++) out[i] = vec[i] * inv;
    return out;
  }

  return { windowedPower, l2Normalize };
})();
