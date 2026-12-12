import { describe, expect, it } from "vitest";
import { fftMagnitudes, hann } from "./fft.js";
import { averageSpectrum, findCutoff, spectrogram } from "./spectrum.js";

function multitone(rate: number, seconds: number, fromHz: number, toHz: number, step: number): Float32Array {
  const n = Math.round(rate * seconds);
  const out = new Float32Array(n);
  const tones: number[] = [];
  for (let f = fromHz; f <= toHz; f += step) tones.push(f);
  const amp = 0.9 / tones.length;
  tones.forEach((f, t) => {
    const phase = t * 1.7;
    for (let i = 0; i < n; i++) out[i] = out[i]! + amp * Math.sin((2 * Math.PI * f * i) / rate + phase);
  });
  return out;
}

describe("fftMagnitudes", () => {
  it("peaks at the bin of a 1 kHz sine at 48 kHz", () => {
    const n = 4096;
    const w = hann(n);
    const frame = new Float32Array(n);
    for (let i = 0; i < n; i++) frame[i] = Math.sin((2 * Math.PI * 1000 * i) / 48000) * w[i]!;
    const mags = fftMagnitudes(frame);
    expect(mags.length).toBe(n / 2 + 1);
    let peak = 0;
    for (let k = 1; k < mags.length; k++) if (mags[k]! > mags[peak]!) peak = k;
    expect(peak).toBe(Math.round(1000 / (48000 / n)));
  });

  it("rejects a size that is not a power of two", () => {
    expect(() => fftMagnitudes(new Float32Array(1000))).toThrow();
  });
});

describe("spectrogram and averageSpectrum", () => {
  it("shows a full-scale sine near 0 dB at its bin, column-major", () => {
    const rate = 48000;
    const sig = new Float32Array(rate);
    for (let i = 0; i < sig.length; i++) sig[i] = Math.sin((2 * Math.PI * 3000 * i) / rate);
    const s = spectrogram(sig, rate, { size: 4096, columns: 10 });
    expect(s.columns).toBe(10);
    expect(s.bins).toBe(2049);
    expect(s.db.length).toBe(10 * 2049);
    expect(s.secondsPerColumn).toBeCloseTo(0.1);
    const bin = Math.round(3000 / s.binHz);
    expect(s.db[3 * s.bins + bin]!).toBeGreaterThan(-1.5);
    expect(Math.min(...s.db)).toBeGreaterThanOrEqual(-140);
    expect(Math.max(...s.db)).toBeLessThanOrEqual(0);
  });

  it("is NaN-safe for silence, empty and short input", () => {
    expect(spectrogram(new Float32Array(100), 44100, { columns: 3 }).db.every((v) => v === -140)).toBe(true);
    expect(spectrogram(new Float32Array(0), 44100, { columns: 3 }).db.every((v) => v === -140)).toBe(true);
    expect(averageSpectrum([], 44100).db.every((v) => v === -140)).toBe(true);
    expect(averageSpectrum([new Float32Array(10)], 44100).db.every(Number.isFinite)).toBe(true);
    expect(findCutoff(averageSpectrum([new Float32Array(5000)], 44100))).toEqual({ hz: 0, cliff: false });
  });

  it("stays fast on a 5-minute 96 kHz stereo song", () => {
    const n = 96000 * 300;
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      l[i] = Math.sin(i * 0.05) * 0.5;
      r[i] = Math.sin(i * 0.031) * 0.5;
    }
    const t0 = Date.now();
    spectrogram(l, 96000);
    averageSpectrum([l, r], 96000);
    expect(Date.now() - t0).toBeLessThan(15000);
  }, 60000);
});

describe("findCutoff", () => {
  it("finds a 16 kHz low-pass and calls it a cliff", () => {
    const sig = multitone(44100, 3, 100, 16000, 100);
    const c = findCutoff(averageSpectrum([sig], 44100));
    expect(c.hz).toBeGreaterThan(15700);
    expect(c.hz).toBeLessThan(16300);
    expect(c.cliff).toBe(true);
  });

  it("finds content up to 20 kHz", () => {
    const sig = multitone(44100, 3, 100, 20000, 100);
    const c = findCutoff(averageSpectrum([sig], 44100));
    expect(c.hz).toBeGreaterThan(19700);
    expect(c.hz).toBeLessThan(20400);
  });
});
