const SAMPLE_RATE = 16000;
const MAX_SECONDS = 8;
const MAX_SAMPLES = SAMPLE_RATE * MAX_SECONDS;
const N_FFT_WIN = 400;
const FFT_SIZE = 512;
const HOP_LENGTH = 160;
const N_FRAMES = 800;
const N_MELS = 80;
const N_BINS = FFT_SIZE / 2 + 1;

let cachedHann = null;
let cachedMelBank = null;
let cachedCos = null;
let cachedSin = null;
let cachedBitRev = null;

function hzToMelSlaney(hz) {
  const fMin = 0.0;
  const fSp = 200.0 / 3.0;
  const minLogHz = 1000.0;
  const minLogMel = (minLogHz - fMin) / fSp;
  const logStep = Math.log(6.4) / 27.0;
  if (hz >= minLogHz) {
    return minLogMel + Math.log(hz / minLogHz) / logStep;
  }
  return (hz - fMin) / fSp;
}

function melToHzSlaney(mel) {
  const fMin = 0.0;
  const fSp = 200.0 / 3.0;
  const minLogHz = 1000.0;
  const minLogMel = (minLogHz - fMin) / fSp;
  const logStep = Math.log(6.4) / 27.0;
  if (mel >= minLogMel) {
    return minLogHz * Math.exp(logStep * (mel - minLogMel));
  }
  return fMin + fSp * mel;
}

function ensureTables() {
  if (cachedHann) return;
  cachedHann = new Float32Array(N_FFT_WIN);
  for (let i = 0; i < N_FFT_WIN; i++) {
    cachedHann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N_FFT_WIN));
  }

  cachedCos = new Float32Array(FFT_SIZE / 2);
  cachedSin = new Float32Array(FFT_SIZE / 2);
  for (let i = 0; i < FFT_SIZE / 2; i++) {
    const angle = (-2 * Math.PI * i) / FFT_SIZE;
    cachedCos[i] = Math.cos(angle);
    cachedSin[i] = Math.sin(angle);
  }
  cachedBitRev = new Uint16Array(FFT_SIZE);
  const bits = Math.log2(FFT_SIZE) | 0;
  for (let i = 0; i < FFT_SIZE; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    cachedBitRev[i] = r;
  }

  const melMin = hzToMelSlaney(0);
  const melMax = hzToMelSlaney(SAMPLE_RATE / 2);
  const melPts = new Float64Array(N_MELS + 2);
  const hzPts = new Float64Array(N_MELS + 2);
  for (let i = 0; i < N_MELS + 2; i++) {
    melPts[i] = melMin + ((melMax - melMin) * i) / (N_MELS + 1);
    hzPts[i] = melToHzSlaney(melPts[i]);
  }
  const fftFreqs = new Float64Array(N_BINS);
  for (let k = 0; k < N_BINS; k++) {
    fftFreqs[k] = (k * SAMPLE_RATE) / FFT_SIZE;
  }

  cachedMelBank = Array.from({ length: N_MELS }, () => []);
  for (let m = 0; m < N_MELS; m++) {
    const fLeft = hzPts[m];
    const fCenter = hzPts[m + 1];
    const fRight = hzPts[m + 2];
    const enorm = 2.0 / Math.max(1e-9, fRight - fLeft);
    const sparse = cachedMelBank[m];
    for (let k = 0; k < N_BINS; k++) {
      const f = fftFreqs[k];
      let w = 0;
      if (f >= fLeft && f <= fCenter && fCenter > fLeft) {
        w = (f - fLeft) / (fCenter - fLeft);
      } else if (f > fCenter && f <= fRight && fRight > fCenter) {
        w = (fRight - f) / (fRight - fCenter);
      }
      if (w > 0) sparse.push([k, w * enorm]);
    }
  }
}

function fftInPlace(re, im) {
  const n = FFT_SIZE;
  for (let i = 0; i < n; i++) {
    const j = cachedBitRev[i];
    if (j > i) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      let tw = 0;
      for (let j = 0; j < half; j++) {
        const wr = cachedCos[tw];
        const wi = cachedSin[tw];
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wr - im[i + j + half] * wi;
        const vIm = re[i + j + half] * wi + im[i + j + half] * wr;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        tw += step;
      }
    }
  }
}

/**
 * Extract [80, 800] Float32 Whisper log-mel spectrogram from 16kHz PCM Float32 samples.
 * Keeps the trailing 8 seconds (left-padded with silence if shorter).
 */
export function extractWhisperMel80(samples) {
  ensureTables();
  const padded = new Float32Array(MAX_SAMPLES);
  if (samples && samples.length > 0) {
    if (samples.length >= MAX_SAMPLES) {
      padded.set(samples.subarray(samples.length - MAX_SAMPLES));
    } else {
      padded.set(samples, MAX_SAMPLES - samples.length);
    }
  }

  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const magSq = new Float32Array(N_BINS);
  const out = new Float32Array(N_MELS * N_FRAMES);
  const halfWin = N_FFT_WIN >> 1;
  let maxLog = -1e9;

  for (let t = 0; t < N_FRAMES; t++) {
    const center = t * HOP_LENGTH;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < N_FFT_WIN; i++) {
      const idx = center + i - halfWin;
      const sample = idx >= 0 && idx < MAX_SAMPLES ? padded[idx] : 0;
      re[i] = sample * cachedHann[i];
    }
    fftInPlace(re, im);
    for (let k = 0; k < N_BINS; k++) {
      magSq[k] = re[k] * re[k] + im[k] * im[k];
    }
    for (let m = 0; m < N_MELS; m++) {
      const sparse = cachedMelBank[m];
      let sum = 0;
      for (let j = 0; j < sparse.length; j++) {
        sum += magSq[sparse[j][0]] * sparse[j][1];
      }
      const lv = Math.log10(Math.max(1e-10, sum));
      if (lv > maxLog) maxLog = lv;
      out[m * N_FRAMES + t] = lv;
    }
  }

  const floorVal = maxLog - 8.0;
  for (let i = 0; i < out.length; i++) {
    const clamped = out[i] < floorVal ? floorVal : out[i];
    out[i] = (clamped + 4.0) / 4.0;
  }
  return out;
}
