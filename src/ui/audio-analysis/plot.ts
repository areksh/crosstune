/**
 * Drawing Compare's charts, DOM-free: the spectrogram's colours and pixels,
 * linear and log frequency axes, zooming by a dragged stretch, the average
 * spectrum's curve and the waveform's columns. The page puts these on canvases.
 */

import type { AverageSpectrum, Spectrogram } from "./spectrum.js";

export interface Range {
  from: number;
  to: number;
}

type Rgb = [number, number, number];

/** One colour per song, from the page's palette (Cover glow): legend, waveform and curve. */
export const SONG_COLOURS = ["#ff6b9a", "#8f7bff", "#4fe0e0", "#ffd778", "#4fe08a", "#f4f4f8"] as const;

/** The lowest frequency a log axis shows. */
export const LOG_FLOOR_HZ = 20;

/** The ramp: the page's ground, violet, pink, gold, white. */
const RAMP: Array<[number, Rgb]> = [
  [0, [14, 15, 20]],
  [0.3, [58, 40, 130]],
  [0.55, [143, 123, 255]],
  [0.75, [255, 120, 170]],
  [0.9, [255, 215, 120]],
  [1, [255, 255, 255]],
];

/** The colour of a level: the ground at `floor` dB and below, white at 0 dB and above. */
export function rampColour(db: number, floor = -120): Rgb {
  const t = floor < 0 ? Math.min(1, Math.max(0, (db - floor) / -floor)) : 1;
  for (let i = 1; i < RAMP.length; i++) {
    const [at, colour] = RAMP[i]!;
    if (t <= at) {
      const [before, from] = RAMP[i - 1]!;
      const f = at > before ? (t - before) / (at - before) : 1;
      return [0, 1, 2].map((c) => Math.round(from[c]! + (colour[c]! - from[c]!) * f)) as Rgb;
    }
  }
  return [255, 255, 255];
}

function logFrom(r: Range): number {
  return Math.max(LOG_FLOOR_HZ, r.from);
}

/** The value at `fraction` (0..1) along an axis. */
export function axisValue(fraction: number, r: Range, log: boolean): number {
  if (!log) return r.from + fraction * (r.to - r.from);
  const lo = Math.log10(logFrom(r));
  const hi = Math.log10(Math.max(logFrom(r), r.to));
  return 10 ** (lo + fraction * (hi - lo));
}

/** Where `value` falls along an axis, 0..1 inside it. */
export function axisFraction(value: number, r: Range, log: boolean): number {
  if (!log) return r.to > r.from ? (value - r.from) / (r.to - r.from) : 0;
  const lo = Math.log10(logFrom(r));
  const hi = Math.log10(Math.max(logFrom(r), r.to));
  if (!(hi > lo) || !(value > 0)) return 0;
  return (Math.log10(value) - lo) / (hi - lo);
}

/**
 * The range between fractions `a` and `b` of `view` (in the axis's own space),
 * at least `minSpan` wide and inside `full`.
 */
export function zoomAxis(view: Range, a: number, b: number, log: boolean, full: Range, minSpan: number): Range {
  let from = axisValue(Math.min(a, b), view, log);
  let to = axisValue(Math.max(a, b), view, log);
  const span = Math.min(Math.max(minSpan, to - from), full.to - full.from);
  if (to - from < span) {
    const centre = (from + to) / 2;
    from = centre - span / 2;
    to = centre + span / 2;
  }
  if (from < full.from) {
    to += full.from - from;
    from = full.from;
  }
  if (to > full.to) {
    from -= to - full.to;
    to = full.to;
  }
  return { from: Math.max(full.from, from), to };
}

/** The [first, last] index of cells of `size` covering `lo..hi`, within `count`. */
function cells(lo: number, hi: number, size: number, count: number): [number, number] {
  const first = Math.min(count - 1, Math.max(0, Math.floor(lo / size)));
  const last = Math.min(count - 1, Math.max(first, Math.ceil(hi / size) - 1));
  return [first, last];
}

/**
 * RGBA pixels (`width` × `height`, top row first) of the part of a spectrogram
 * in `time` (seconds) and `freq` (Hz). Each pixel takes the loudest cell it
 * covers, so a narrow line (a watermark) stays visible when zoomed out.
 */
export function renderSpectrogram(
  spec: Spectrogram,
  time: Range,
  freq: Range,
  log: boolean,
  width: number,
  height: number,
  floor = -120,
): Uint8ClampedArray {
  const px = new Uint8ClampedArray(Math.max(0, width * height * 4));
  if (width <= 0 || height <= 0 || spec.columns <= 0 || spec.bins <= 0) return px;
  // Bin k is centred on k × binHz: shift by half a bin so cells() can treat it as a span.
  const half = spec.binHz / 2;
  const rows = new Int32Array(height * 2);
  for (let y = 0; y < height; y++) {
    const hzTop = axisValue(1 - y / height, freq, log);
    const hzBottom = axisValue(1 - (y + 1) / height, freq, log);
    const [b0, b1] = cells(hzBottom + half, hzTop + half, spec.binHz, spec.bins);
    rows[y * 2] = b0;
    rows[y * 2 + 1] = b1;
  }
  // The ramp in quarter-dB steps from the floor to 0 dB.
  const steps = Math.max(1, Math.round(-floor * 4));
  const lut = new Uint8Array((steps + 1) * 3);
  for (let i = 0; i <= steps; i++) lut.set(rampColour(floor + i / 4, floor), i * 3);
  const loudest = new Float32Array(height);
  for (let x = 0; x < width; x++) {
    const t0 = axisValue(x / width, time, false);
    const t1 = axisValue((x + 1) / width, time, false);
    const [c0, c1] = spec.secondsPerColumn > 0 ? cells(t0, t1, spec.secondsPerColumn, spec.columns) : [0, 0];
    loudest.fill(-Infinity);
    // Column-major cells: each column's bins are read in order.
    for (let c = c0; c <= c1; c++) {
      const base = c * spec.bins;
      for (let y = 0; y < height; y++) {
        let v = loudest[y]!;
        for (let k = rows[y * 2]!, last = rows[y * 2 + 1]!; k <= last; k++) {
          const d = spec.db[base + k]!;
          if (d > v) v = d;
        }
        loudest[y] = v;
      }
    }
    for (let y = 0; y < height; y++) {
      const step = Math.min(steps, Math.max(0, Math.round((loudest[y]! - floor) * 4)));
      const i = (y * width + x) * 4;
      px[i] = lut[step * 3]!;
      px[i + 1] = lut[step * 3 + 1]!;
      px[i + 2] = lut[step * 3 + 2]!;
      px[i + 3] = 255;
    }
  }
  return px;
}

/** Round frequencies to label an axis: about five on a linear one, 1-2-5 steps on a log one. */
export function frequencyTicks(r: Range, log: boolean): number[] {
  const out: number[] = [];
  if (log) {
    for (let decade = 1; decade <= 1e6; decade *= 10) {
      for (const m of [1, 2, 5]) {
        const hz = m * decade;
        if (hz >= Math.max(LOG_FLOOR_HZ, r.from) && hz <= r.to) out.push(hz);
      }
    }
    return out;
  }
  const raw = (r.to - r.from) / 5;
  if (!(raw > 0)) return out;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power;
  for (let hz = Math.ceil(r.from / step) * step; hz <= r.to + 1e-9; hz += step) out.push(Math.round(hz * 1000) / 1000);
  return out;
}

export function formatHz(hz: number): string {
  return hz >= 1000 ? `${Number((hz / 1000).toFixed(2))} kHz` : `${Math.round(hz)} Hz`;
}

/**
 * Points (x, y in pixels, y down) of an average spectrum across `width`
 * columns: the level at each column's frequency, interpolated between bins,
 * up to the song's own Nyquist. `levels` is the dB range from the bottom to the top.
 */
export function curvePoints(
  avg: AverageSpectrum,
  freq: Range,
  levels: Range,
  log: boolean,
  width: number,
  height: number,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const nyquist = (avg.db.length - 1) * avg.binHz;
  for (let x = 0; x < width; x++) {
    const hz = axisValue(width > 1 ? x / (width - 1) : 0, freq, log);
    if (hz > nyquist + 1e-9 || !(avg.binHz > 0)) break;
    const at = Math.min(avg.db.length - 1, Math.max(0, hz / avg.binHz));
    const k = Math.floor(at);
    const next = avg.db[Math.min(avg.db.length - 1, k + 1)]!;
    const db = avg.db[k]! + (next - avg.db[k]!) * (at - k);
    const f = Math.min(1, Math.max(0, axisFraction(db, levels, false)));
    out.push([x, (1 - f) * height]);
  }
  return out;
}

/** One [min, max] per pixel column from a waveform's points. */
export function waveformColumns(min: Float32Array, max: Float32Array, width: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const n = Math.min(min.length, max.length);
  if (n === 0) return out;
  for (let x = 0; x < width; x++) {
    const from = Math.min(n - 1, Math.floor((x * n) / width));
    const to = Math.max(from + 1, Math.floor(((x + 1) * n) / width));
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = from; i < Math.min(to, n); i++) {
      if (min[i]! < lo) lo = min[i]!;
      if (max[i]! > hi) hi = max[i]!;
    }
    out.push([lo, hi]);
  }
  return out;
}
