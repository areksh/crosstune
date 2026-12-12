/**
 * Loudness per ITU-R BS.1770-4 (K-weighting, gating, true peak) and loudness
 * range per EBU Tech 3342. Pure and DOM-free, so it runs in a Worker.
 *
 * Silence (or input shorter than one gating block, or fully gated away) has no
 * loudness: integratedLufs is -Infinity and rangeLu is 0. True peak follows the
 * -140 dB floor of levels.ts.
 */

const FLOOR_DB = -140;

export interface Biquad {
  b: [number, number, number];
  a: [number, number]; // a1, a2 (a0 normalised to 1)
}

/**
 * The two K-weighting biquads for any sample rate, by bilinear transform of the
 * analogue prototypes (a high shelf and a high-pass, RLB).
 */
export function kWeighting(sampleRate: number): { shelf: Biquad; highpass: Biquad } {
  // Shelf prototype.
  const f0 = 1681.974450955533;
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / sampleRate);
  const Vh = 10 ** (G / 20);
  const Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf: Biquad = {
    b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0],
    a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0],
  };
  // High-pass prototype.
  const fh = 38.13547087602444;
  const Qh = 0.5003270373238773;
  K = Math.tan((Math.PI * fh) / sampleRate);
  a0 = 1 + K / Qh + K * K;
  const highpass: Biquad = {
    b: [1, -2, 1],
    a: [(2 * (K * K - 1)) / a0, (1 - K / Qh + K * K) / a0],
  };
  return { shelf, highpass };
}

/** Mean square of the K-weighted signal per 100 ms sub-block, summed over channels. */
function subBlockEnergies(channels: Float32Array[], sampleRate: number, length: number): Float64Array {
  const sub = Math.max(1, Math.round(sampleRate * 0.1));
  const count = Math.floor(length / sub);
  const energy = new Float64Array(count);
  const { shelf, highpass } = kWeighting(sampleRate);
  const [sb0, sb1, sb2] = shelf.b;
  const [sa1, sa2] = shelf.a;
  const [ha1, ha2] = highpass.a;
  for (const ch of channels) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0; // shelf state
    let u1 = 0, u2 = 0, v1 = 0, v2 = 0; // high-pass state
    for (let s = 0; s < count; s++) {
      let sum = 0;
      for (let i = s * sub, end = i + sub; i < end; i++) {
        const x = ch[i]!;
        const y = sb0 * x + sb1 * x1 + sb2 * x2 - sa1 * y1 - sa2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        const v = y - 2 * u1 + u2 - ha1 * v1 - ha2 * v2;
        u2 = u1; u1 = y; v2 = v1; v1 = v;
        sum += v * v;
      }
      energy[s]! += sum / sub;
    }
  }
  return energy;
}

/** Mean power of every window of `size` consecutive sub-blocks. */
function windowPowers(energy: Float64Array, size: number): Float64Array {
  const n = energy.length - size + 1;
  if (n <= 0) return new Float64Array(0);
  const out = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < size; i++) sum += energy[i]!;
  out[0] = sum / size;
  for (let i = 1; i < n; i++) {
    sum += energy[i + size - 1]! - energy[i - 1]!;
    out[i] = Math.max(0, sum) / size;
  }
  return out;
}

const toLufs = (power: number): number => -0.691 + 10 * Math.log10(power);
const toPower = (lufs: number): number => 10 ** ((lufs + 0.691) / 10);

function mean(values: number[]): number {
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}

function integrated(powers: Float64Array): number {
  const abs = toPower(-70);
  const above = Array.from(powers).filter((p) => p > abs);
  if (above.length === 0) return -Infinity;
  const rel = toPower(toLufs(mean(above)) - 10);
  const gated = above.filter((p) => p > rel);
  return gated.length === 0 ? -Infinity : toLufs(mean(gated));
}

function range(powers: Float64Array): number {
  const abs = toPower(-70);
  const above = Array.from(powers).filter((p) => p > abs);
  if (above.length === 0) return 0;
  const rel = toPower(toLufs(mean(above)) - 20);
  const levels = above.filter((p) => p > rel).map(toLufs).sort((a, b) => a - b);
  if (levels.length === 0) return 0;
  const at = (p: number): number => {
    const pos = p * (levels.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(levels.length - 1, lo + 1);
    return levels[lo]! + (levels[hi]! - levels[lo]!) * (pos - lo);
  };
  return Math.max(0, at(0.95) - at(0.1));
}

// True peak by oversampling. BS.1770-4 Annex 2 asks for the signal to be
// oversampled to about 192 kHz: 4x at 44.1 and 48 kHz, 2x at 88.2 and 96 kHz,
// and nothing at 176.4 kHz and above, where the sample peak already is the true
// peak to within the measurement's accuracy (a faster rate leaves less room for
// a peak between samples). See oversamplingFactor. Each interpolated phase is a
// Hann-windowed sinc of 12 taps; the 4x case has three (the original sample is
// the fourth), the 2x case only the middle one (the same kernel as 4x phase 2).
const PHASES: Float64Array[] = [1, 2, 3].map((p) => {
  const taps = new Float64Array(12);
  let sum = 0;
  for (let j = 0; j < 12; j++) {
    const t = j - 5 - p / 4; // tap offsets -5..6 around the sample
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    taps[j] = sinc * 0.5 * (1 + Math.cos((Math.PI * t) / 6));
    sum += taps[j]!;
  }
  for (let j = 0; j < 12; j++) taps[j]! /= sum;
  return taps;
});
// No interpolated sample can exceed the local peak times this.
const GAIN_BOUND = Math.max(...PHASES.map((h) => h.reduce((s, v) => s + Math.abs(v), 0)));

/** 4 below 60 kHz, 2 below 120 kHz, otherwise 1 (the sample peak). */
export function oversamplingFactor(sampleRate: number): 1 | 2 | 4 {
  return sampleRate < 60000 ? 4 : sampleRate < 120000 ? 2 : 1;
}

function truePeak(channels: Float32Array[], factor: 1 | 2 | 4): number {
  let best = 0;
  if (factor === 1) {
    for (const ch of channels) for (let i = 0; i < ch.length; i++) best = Math.max(best, Math.abs(ch[i]!));
    return best > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(best)) : FLOOR_DB;
  }
  const phases = factor === 4 ? 3 : 1;
  const gainBound = factor === 4 ? GAIN_BOUND : Math.max(1, PHASES[1]!.reduce((s, v) => s + Math.abs(v), 0));
  const block = 8; // not narrower than the 5 + 6 sample reach of the taps allows for
  const h1 = PHASES[0]!, h2 = PHASES[1]!, h3 = PHASES[2]!;
  const kernel = new Float64Array(36);
  kernel.set(h1, 0);
  kernel.set(h2, 12);
  kernel.set(h3, 24);
  for (const ch of channels) {
    const n = ch.length;
    const blocks = Math.ceil(n / block);
    const bm = new Float64Array(blocks);
    for (let b = 0; b < blocks; b++) {
      let m = 0;
      for (let i = b * block, end = Math.min(n, i + block); i < end; i++) {
        const a = Math.abs(ch[i]!);
        if (a > m) m = a;
      }
      bm[b] = m;
      if (m > best) best = m;
    }
    for (let b = 0; b < blocks; b++) {
      const local = Math.max(bm[b]!, bm[b - 1] ?? 0, bm[b + 1] ?? 0);
      if (local * gainBound <= best) continue;
      for (let i = b * block, end = Math.min(n, i + block); i < end; i++) {
        if (i >= 5 && i + 6 < n) {
          const o = i - 5;
          if (factor === 2) {
            let a = 0;
            for (let j = 0; j < 6; j++) a += (ch[o + j]! + ch[o + 11 - j]!) * h2[j]!;
            if (Math.abs(a) > best) best = Math.abs(a);
            continue;
          }
          // Phase 3 mirrors phase 1 and phase 2 is symmetric, so 18 products serve all three.
          let a1 = 0, a2 = 0, a3 = 0;
          for (let j = 0; j < 6; j++) {
            const x = ch[o + j]!;
            const y = ch[o + 11 - j]!;
            a1 += x * h1[j]! + y * h1[11 - j]!;
            a3 += y * h1[j]! + x * h1[11 - j]!;
            a2 += (x + y) * h2[j]!;
          }
          const m = Math.max(Math.abs(a1), Math.abs(a2), Math.abs(a3));
          if (m > best) best = m;
        } else {
          for (let p = 0; p < phases; p++) {
            const kp = factor === 4 ? p : 1;
            let acc = 0;
            for (let j = 0; j < 12; j++) {
              const k = i - 5 + j;
              if (k >= 0 && k < n) acc += ch[k]! * kernel[kp * 12 + j]!;
            }
            if (Math.abs(acc) > best) best = Math.abs(acc);
          }
        }
      }
    }
  }
  return best > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(best)) : FLOOR_DB;
}

export function loudness(
  channels: Float32Array[],
  sampleRate: number,
): { integratedLufs: number; rangeLu: number; truePeakDb: number } {
  const length = channels.reduce((m, ch) => Math.min(m, ch.length), Infinity);
  if (channels.length === 0 || !(length > 0)) {
    return { integratedLufs: -Infinity, rangeLu: 0, truePeakDb: FLOOR_DB };
  }
  const energy = subBlockEnergies(channels, sampleRate, length);
  return {
    integratedLufs: integrated(windowPowers(energy, 4)),
    rangeLu: range(windowPowers(energy, 30)),
    truePeakDb: truePeak(channels, oversamplingFactor(sampleRate)),
  };
}
