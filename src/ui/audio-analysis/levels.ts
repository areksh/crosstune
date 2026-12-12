const FLOOR_DB = -140;

function db20(x: number): number {
  return x > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(x)) : FLOOR_DB;
}

/**
 * The bit depth the samples really use. Web Audio decodes integer PCM to
 * float as int / 2^(bits-1), so the integer at `claimed` bits is recovered and
 * the trailing zero bits common to every sample are padding.
 */
export function realBitDepth(channels: Float32Array[], claimed: number): number {
  const scale = 2 ** (claimed - 1);
  let acc = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      acc |= Math.round(ch[i]! * scale);
      if ((acc & 1) === 1) return claimed;
    }
  }
  if (acc === 0) return claimed;
  const trailing = 31 - Math.clz32(acc & -acc);
  return Math.max(1, claimed - trailing);
}

export function samplePeakDb(channels: Float32Array[]): number {
  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]!);
      if (a > peak) peak = a;
    }
  }
  return db20(peak);
}

/** Runs of at least `minRun` consecutive samples at full scale, per channel. */
export function clipping(channels: Float32Array[], minRun = 3): { runs: number; samples: number } {
  let runs = 0;
  let samples = 0;
  for (const ch of channels) {
    let run = 0;
    let sign = 0;
    for (let i = 0; i <= ch.length; i++) {
      const v = i < ch.length ? ch[i]! : 0;
      const s = v >= 0.9999 ? 1 : v <= -0.9999 ? -1 : 0;
      if (s !== 0 && (run === 0 || s === sign)) {
        run++;
        sign = s;
      } else {
        if (run >= minRun) {
          runs++;
          samples += run;
        }
        run = s !== 0 ? 1 : 0;
        sign = s;
      }
    }
  }
  return { runs, samples };
}

export function dcOffsetDb(channels: Float32Array[]): number[] {
  return channels.map((ch) => {
    if (ch.length === 0) return FLOOR_DB;
    let sum = 0;
    for (let i = 0; i < ch.length; i++) sum += ch[i]!;
    return db20(Math.abs(sum / ch.length));
  });
}

function rms(ch: Float32Array): number {
  if (ch.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < ch.length; i++) sum += ch[i]! * ch[i]!;
  return Math.sqrt(sum / ch.length);
}

/** Left RMS minus right RMS in dB; 0 for one channel. */
export function balanceDb(channels: Float32Array[]): number {
  const [l, r] = channels;
  if (!l || !r) return 0;
  return db20(rms(l)) - db20(rms(r));
}

/** Zero-lag correlation of the first two channels, -1..1; 1 for mono or silence. */
export function correlation(channels: Float32Array[]): number {
  const [l, r] = channels;
  if (!l || !r) return 1;
  const n = Math.min(l.length, r.length);
  let lr = 0;
  let ll = 0;
  let rr = 0;
  for (let i = 0; i < n; i++) {
    const a = l[i]!;
    const b = r[i]!;
    lr += a * b;
    ll += a * a;
    rr += b * b;
  }
  const d = Math.sqrt(ll * rr);
  if (!(d > 0)) return 1;
  return Math.max(-1, Math.min(1, lr / d));
}

/** Min and max over every channel in each of `points` equal slices. */
export function waveform(channels: Float32Array[], points = 1000): { min: Float32Array; max: Float32Array } {
  const min = new Float32Array(points);
  const max = new Float32Array(points);
  const length = channels.reduce((m, ch) => Math.max(m, ch.length), 0);
  if (length === 0) return { min, max };
  for (let p = 0; p < points; p++) {
    const from = Math.floor((p * length) / points);
    const to = Math.max(from + 1, Math.floor(((p + 1) * length) / points));
    let lo = Infinity;
    let hi = -Infinity;
    for (const ch of channels) {
      for (let i = from; i < Math.min(to, ch.length); i++) {
        const v = ch[i]!;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    min[p] = Number.isFinite(lo) ? lo : 0;
    max[p] = Number.isFinite(hi) ? hi : 0;
  }
  return { min, max };
}
