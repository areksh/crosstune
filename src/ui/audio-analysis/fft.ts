/** Iterative radix-2 FFT with twiddles and bit-reversal table made once per size. */
export interface Fft {
  readonly size: number;
  /** In place: `re` and `im` hold `size` values. */
  transform(re: Float32Array, im: Float32Array): void;
}

const cache = new Map<number, Fft>();

export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0;
}

export function makeFft(size: number): Fft {
  if (!isPowerOfTwo(size)) throw new Error(`FFT size must be a power of two, got ${size}`);
  const hit = cache.get(size);
  if (hit) return hit;
  const half = size / 2;
  const cos = new Float32Array(half);
  const sin = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size);
    sin[i] = -Math.sin((2 * Math.PI * i) / size);
  }
  const bits = Math.log2(size);
  const rev = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const fft: Fft = {
    size,
    transform(re, im) {
      for (let i = 0; i < size; i++) {
        const j = rev[i]!;
        if (j > i) {
          const tr = re[i]!;
          re[i] = re[j]!;
          re[j] = tr;
          const ti = im[i]!;
          im[i] = im[j]!;
          im[j] = ti;
        }
      }
      for (let len = 2; len <= size; len <<= 1) {
        const h = len >> 1;
        const step = size / len;
        for (let start = 0; start < size; start += len) {
          for (let k = 0, t = 0; k < h; k++, t += step) {
            const wr = cos[t]!;
            const wi = sin[t]!;
            const a = start + k;
            const b = a + h;
            const xr = re[b]! * wr - im[b]! * wi;
            const xi = re[b]! * wi + im[b]! * wr;
            re[b] = re[a]! - xr;
            im[b] = im[a]! - xi;
            re[a] = re[a]! + xr;
            im[a] = im[a]! + xi;
          }
        }
      }
    },
  };
  cache.set(size, fft);
  return fft;
}

const windows = new Map<number, Float32Array>();

/** The Hann window of `n` points (cached; do not modify). */
export function hann(n: number): Float32Array {
  let w = windows.get(n);
  if (!w) {
    w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    windows.set(n, w);
  }
  return w;
}

/**
 * Magnitudes of bins 0..n/2 of a real frame (length a power of two), as
 * |X[k]|, unscaled. Apply the window first (`hann(n)`).
 */
export function fftMagnitudes(frame: Float32Array): Float32Array {
  const n = frame.length;
  const fft = makeFft(n);
  const re = Float32Array.from(frame);
  const im = new Float32Array(n);
  fft.transform(re, im);
  const out = new Float32Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) out[k] = Math.hypot(re[k]!, im[k]!);
  return out;
}
