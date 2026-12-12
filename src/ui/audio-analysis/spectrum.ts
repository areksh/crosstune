import { hann, makeFft } from "./fft.js";

const FLOOR_DB = -140;

export interface Spectrogram {
  columns: number;
  bins: number;
  /** Column-major (`db[column * bins + bin]`), clamped to -140..0 dBFS. */
  db: Float32Array;
  binHz: number;
  secondsPerColumn: number;
}

export interface AverageSpectrum {
  binHz: number;
  db: Float32Array;
}

function toDb(power: number): number {
  if (!(power > 0)) return FLOOR_DB;
  return Math.min(0, Math.max(FLOOR_DB, 10 * Math.log10(power)));
}

/** Start of frame `i` of `count` spread evenly over a signal of `length`. */
function frameStart(i: number, count: number, length: number, size: number): number {
  const room = Math.max(0, length - size);
  return count <= 1 ? Math.floor(room / 2) : Math.round((i * room) / (count - 1));
}

/**
 * Computes `power[k]` for one frame into `power` (adding when `accumulate`),
 * scaled so a full-scale sine reads 0 dBFS. The frame is zero-padded past the
 * end of `signal`. `re`, `im` are scratch buffers of `size`.
 */
function framePower(
  signal: Float32Array,
  start: number,
  size: number,
  re: Float32Array,
  im: Float32Array,
  power: Float64Array,
  scale: number,
): void {
  const w = hann(size);
  const available = Math.max(0, Math.min(size, signal.length - start));
  for (let i = 0; i < available; i++) re[i] = signal[start + i]! * w[i]!;
  for (let i = available; i < size; i++) re[i] = 0;
  im.fill(0);
  makeFft(size).transform(re, im);
  for (let k = 0; k <= size / 2; k++) {
    const m = Math.hypot(re[k]!, im[k]!) * scale;
    power[k] = (power[k] ?? 0) + m * m;
  }
}

function windowScale(size: number): number {
  let sum = 0;
  for (const v of hann(size)) sum += v;
  return sum > 0 ? 2 / sum : 0;
}

export function spectrogram(
  mono: Float32Array,
  sampleRate: number,
  options: { size?: number; columns?: number } = {},
): Spectrogram {
  const size = options.size ?? 4096;
  const columns = Math.max(1, Math.floor(options.columns ?? 1200));
  const bins = size / 2 + 1;
  const db = new Float32Array(columns * bins).fill(FLOOR_DB);
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  const power = new Float64Array(bins);
  const scale = windowScale(size);
  if (mono.length > 0) {
    for (let c = 0; c < columns; c++) {
      power.fill(0);
      framePower(mono, frameStart(c, columns, mono.length, size), size, re, im, power, scale);
      const base = c * bins;
      for (let k = 0; k < bins; k++) db[base + k] = toDb(power[k]!);
    }
  }
  return {
    columns,
    bins,
    db,
    binHz: sampleRate / size,
    secondsPerColumn: sampleRate > 0 ? mono.length / sampleRate / columns : 0,
  };
}

/** Power averaged over frames spread across the song and over every channel. */
export function averageSpectrum(channels: Float32Array[], sampleRate: number, size = 8192): AverageSpectrum {
  const bins = size / 2 + 1;
  const power = new Float64Array(bins);
  const frame = new Float64Array(bins);
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  const scale = windowScale(size);
  const maxFrames = 1500;
  let used = 0;
  for (const ch of channels) {
    if (ch.length === 0) continue;
    const count = Math.max(1, Math.min(maxFrames, Math.ceil(ch.length / size)));
    for (let i = 0; i < count; i++) {
      frame.fill(0);
      framePower(ch, frameStart(i, count, ch.length, size), size, re, im, frame, scale);
      for (let k = 0; k < bins; k++) power[k] = power[k]! + frame[k]! / count;
    }
    used++;
  }
  const db = new Float32Array(bins);
  for (let k = 0; k < bins; k++) db[k] = toDb(used > 0 ? power[k]! / used : 0);
  return { binHz: sampleRate / size, db };
}

/**
 * The highest frequency still within 30 dB of the 1-4 kHz median level (the
 * spectrum smoothed over about 300 Hz in power); `cliff` when the level then
 * falls by more than 40 dB within 500 Hz above it (a filter, not a roll-off).
 */
export function findCutoff(avg: AverageSpectrum): { hz: number; cliff: boolean } {
  const { binHz, db } = avg;
  const n = db.length;
  if (n < 3 || !(binHz > 0)) return { hz: 0, cliff: false };
  const radius = Math.max(1, Math.round(150 / binHz));
  const prefix = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) prefix[k + 1] = prefix[k]! + 10 ** (db[k]! / 10);
  const smooth = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const lo = Math.max(0, k - radius);
    const hi = Math.min(n - 1, k + radius);
    smooth[k] = toDb((prefix[hi + 1]! - prefix[lo]!) / (hi - lo + 1));
  }
  const lo = Math.max(0, Math.ceil(1000 / binHz));
  const hi = Math.min(n - 1, Math.floor(4000 / binHz));
  if (hi < lo) return { hz: 0, cliff: false };
  const band = Array.from(smooth.subarray(lo, hi + 1)).sort((a, b) => a - b);
  const median = band[Math.floor(band.length / 2)]!;
  if (median <= FLOOR_DB + 1) return { hz: 0, cliff: false };
  const threshold = median - 30;
  let top = hi;
  for (let k = n - 1; k > hi; k--) {
    if (smooth[k]! >= threshold) {
      top = k;
      break;
    }
  }
  const above = top + Math.round(500 / binHz);
  const cliff = above < n && smooth[top]! - smooth[above]! > 40;
  return { hz: top * binHz, cliff };
}
