import { describe, expect, it } from "vitest";
import { difference, findOffset, matchGains, residualDb, resampleLinear } from "./align.js";

function noise(n: number, seed = 1): Float32Array {
  const out = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = (s / 2 ** 32 - 0.5) * 0.5;
  }
  return out;
}
function delay(x: Float32Array, n: number): Float32Array {
  const out = new Float32Array(x.length);
  out.set(x.subarray(0, x.length - n), n);
  return out;
}
function sine(freq: number, rate: number, seconds: number, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.floor(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

describe("findOffset", () => {
  it("is positive when b lags a", () => {
    const a = noise(44100 * 3);
    expect(findOffset(a, delay(a, 480), 44100)).toBe(480);
  });
  it("is negative when b leads a", () => {
    const a = noise(44100 * 3);
    expect(findOffset(delay(a, 300), a, 44100)).toBe(-300);
  });
  it("refines at full rate above 48 kHz", () => {
    const a = noise(96000 * 3);
    expect(findOffset(a, delay(a, 481), 96000)).toBe(481);
    expect(findOffset(a, delay(a, 0), 96000)).toBe(0);
  });
  it("gives 0 for silence", () => {
    expect(findOffset(new Float32Array(44100), new Float32Array(44100), 44100)).toBe(0);
    expect(findOffset(new Float32Array(96000), new Float32Array(96000), 96000)).toBe(0);
  });
  it("finds content after silent heads", () => {
    const content = noise(44100 * 3);
    const a = new Float32Array(44100 * 5);
    a.set(content, 44100);
    const b = new Float32Array(44100 * 5);
    b.set(content, 44100 + 480);
    expect(findOffset(a, b, 44100)).toBe(480);
  });
  it("is not clamped by short signals", () => {
    const a = noise(48000 * 2);
    const longB = new Float32Array(48000 * 5);
    longB.set(a, 50000);
    expect(findOffset(a, longB, 48000, 5)).toBe(50000);
    const longA = new Float32Array(48000 * 5);
    longA.set(a, 50000);
    expect(findOffset(longA, a, 48000, 5)).toBe(-50000);
  });
  it("copes with empty input", () => {
    expect(findOffset(new Float32Array(0), noise(100), 44100)).toBe(0);
  });
});

describe("difference and residualDb", () => {
  it("is silent for identical signals", () => {
    const a = [noise(4000)];
    const d = difference(a, [noise(4000)], 0, 1);
    expect(residualDb(a, d)).toBeLessThanOrEqual(-140);
  });
  it("finds a tone at -60 dB relative", () => {
    const base = noise(44100);
    const tone = sine(1000, 44100, 1, 0.001);
    const b = base.map((v, i) => v + tone[i]!);
    const a = [base];
    const rmsBase = Math.sqrt(base.reduce((s, v) => s + v * v, 0) / base.length);
    const rmsTone = 0.001 / Math.SQRT2;
    const expected = 20 * Math.log10(rmsTone / rmsBase);
    expect(residualDb(a, difference(a, [b], 0, 1))).toBeCloseTo(expected, 0);
  });
  it("applies the offset and uses the overlap and smaller channel count", () => {
    const a = [Float32Array.from([1, 2, 3, 4, 5]), Float32Array.from([1, 1, 1, 1, 1])];
    const b = [Float32Array.from([9, 1, 2, 3])];
    const d = difference(a, b, 1, 1);
    expect(d).toHaveLength(1);
    expect(Array.from(d[0]!)).toEqual([0, 0, 0]);
    expect(Array.from(difference(b, a, -1, 1)[0]!)).toEqual([0, 0, 0]);
  });
  it("compares a 60 s and a 75 s pair over the overlap", () => {
    const rate = 8000;
    const mix = (n: number) => {
      const t = sine(300, rate, n / rate, 0.3);
      const u = noise(n, 7);
      return t.map((v, i) => v + u[i]! * 0.2);
    };
    const a = [mix(rate * 60)];
    const b = [mix(rate * 75)];
    const d = difference(a, b, 0, 1);
    expect(d[0]!.length).toBe(a[0]!.length);
    expect(Number.isFinite(residualDb(a, d))).toBe(true);
  });
  it("aligns 44.1 kHz and 96 kHz copies after resampling", () => {
    const a = sine(440, 44100, 1);
    const b = resampleLinear(sine(440, 96000, 1), 96000, 44100);
    expect(b.length).toBe(44100);
    const d = difference([a], [b], 0, 1);
    expect(residualDb([a], d)).toBeLessThan(-40);
  });
});

describe("matchGains", () => {
  it("brings each down to the quietest", () => {
    const g = matchGains([-10, -14]);
    expect(g[0]).toBeCloseTo(10 ** (-4 / 20), 10);
    expect(g[1]).toBe(1);
  });
  it("handles empty", () => expect(matchGains([])).toEqual([]));
});
