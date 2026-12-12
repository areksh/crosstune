import { makeFft } from "./fft.js";

const FLOOR_DB = -140;
const ANALYSIS_SECONDS = 30;
const REFINE_SECONDS = 10;
const COARSE_RATE = 48000;

function monoHead(x: Float32Array, seconds: number, sampleRate: number): Float32Array {
  return x.subarray(0, Math.min(x.length, Math.floor(seconds * sampleRate)));
}

/** Average every `k` samples (a box filter, so the decimation does not alias much). */
function decimate(x: Float32Array, k: number): Float32Array {
  if (k <= 1) return x;
  const out = new Float32Array(Math.floor(x.length / k));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let j = 0; j < k; j++) s += x[i * k + j]!;
    out[i] = s / k;
  }
  return out;
}

/** The lag in `[-maxLag, maxLag]` at which sum a[n]·b[n+lag] peaks, by one FFT. */
function fftLag(a: Float32Array, b: Float32Array, maxLag: number): number {
  if (a.length === 0 || b.length === 0) return 0;
  let size = 2;
  while (size < a.length + b.length) size *= 2;
  const fft = makeFft(size);
  const ar = new Float32Array(size);
  const ai = new Float32Array(size);
  const br = new Float32Array(size);
  const bi = new Float32Array(size);
  ar.set(a);
  br.set(b);
  fft.transform(ar, ai);
  fft.transform(br, bi);
  // conj(A)·B, then the inverse by conjugating in and out.
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const pr = ar[i]! * br[i]! + ai[i]! * bi[i]!;
    const pi = ar[i]! * bi[i]! - ai[i]! * br[i]!;
    re[i] = pr;
    im[i] = -pi;
  }
  fft.transform(re, im);
  // Only lags where the signals overlap, and ties go to the smaller |lag|.
  const lo = Math.max(-maxLag, -(a.length - 1));
  const hi = Math.min(maxLag, b.length - 1);
  let best = 0;
  let bestValue = 0;
  for (let lag = lo; lag <= hi; lag++) {
    const v = re[lag >= 0 ? lag : size + lag]!;
    if (v > bestValue || (v === bestValue && v > 0 && Math.abs(lag) < Math.abs(best))) {
      bestValue = v;
      best = lag;
    }
  }
  return best;
}

/**
 * Samples by which `b` lags `a` (b = a delayed by 480 gives +480), searched within
 * ±`maxSeconds`. Correlates the first 30 s of each in one FFT; above 48 kHz it finds
 * the lag coarsely on a decimated copy, then refines at full rate within ±k samples.
 */
export function findOffset(a: Float32Array, b: Float32Array, sampleRate: number, maxSeconds = 5): number {
  const k = Math.max(1, Math.floor(sampleRate / COARSE_RATE));
  const ha = monoHead(a, ANALYSIS_SECONDS, sampleRate);
  const hb = monoHead(b, ANALYSIS_SECONDS, sampleRate);
  const maxLag = Math.floor(maxSeconds * sampleRate);
  const coarse = fftLag(decimate(ha, k), decimate(hb, k), Math.ceil(maxLag / k));
  if (k === 1) return coarse;
  const centre = coarse * k;
  const n = Math.min(ha.length, hb.length, Math.floor(REFINE_SECONDS * sampleRate));
  let best = 0;
  let bestValue = 0;
  for (let lag = centre - k; lag <= centre + k; lag++) {
    if (Math.abs(lag) > maxLag) continue;
    let s = 0;
    const from = Math.max(0, -lag);
    const to = Math.min(n, hb.length - lag, ha.length);
    for (let i = from; i < to; i++) s += ha[i]! * hb[i + lag]!;
    if (s > bestValue || (s === bestValue && s > 0 && Math.abs(lag) < Math.abs(best))) {
      bestValue = s;
      best = lag;
    }
  }
  return best;
}

/** Mix channels to mono. */
export function toMono(channels: Float32Array[]): Float32Array {
  const first = channels[0];
  if (!first) return new Float32Array(0);
  if (channels.length === 1) return first;
  const out = new Float32Array(first.length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i]! += ch[i] ?? 0;
  for (let i = 0; i < out.length; i++) out[i] = out[i]! / channels.length;
  return out;
}

/**
 * a − gainB·b over the overlap. A positive offset drops the first `offset` samples of b,
 * a negative one drops samples from a. The channel count is the smaller of the two.
 */
export function difference(a: Float32Array[], b: Float32Array[], offset: number, gainB: number): Float32Array[] {
  const channels = Math.min(a.length, b.length);
  const out: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    const x = a[c]!;
    const y = b[c]!;
    const skipA = offset < 0 ? -offset : 0;
    const skipB = offset > 0 ? offset : 0;
    const length = Math.max(0, Math.min(x.length - skipA, y.length - skipB));
    const d = new Float32Array(length);
    for (let i = 0; i < length; i++) d[i] = x[i + skipA]! - gainB * y[i + skipB]!;
    out.push(d);
  }
  return out;
}

function rms(channels: Float32Array[]): number {
  let sum = 0;
  let count = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) sum += ch[i]! * ch[i]!;
    count += ch.length;
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
}

/** The difference's RMS relative to a's, in dB; −140 for silence, never NaN. */
export function residualDb(a: Float32Array[], diff: Float32Array[]): number {
  const d = rms(diff);
  const r = rms(a);
  if (!(d > 0) || !(r > 0)) return FLOOR_DB;
  return Math.max(FLOOR_DB, 20 * Math.log10(d / r));
}

/** Linear gains bringing each track down to the quietest, which gets exactly 1. */
export function matchGains(lufs: number[]): number[] {
  if (lufs.length === 0) return [];
  const quietest = Math.min(...lufs);
  return lufs.map((l) => (l === quietest ? 1 : 10 ** ((quietest - l) / 20)));
}

/** Linear-interpolation resampling, for putting two copies at one rate. */
export function resampleLinear(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  const length = Math.floor((x.length * to) / from);
  const out = new Float32Array(length);
  const step = from / to;
  for (let i = 0; i < length; i++) {
    const pos = i * step;
    const j = Math.floor(pos);
    const f = pos - j;
    const y0 = x[j] ?? 0;
    const y1 = x[Math.min(j + 1, x.length - 1)] ?? y0;
    out[i] = y0 + (y1 - y0) * f;
  }
  return out;
}
