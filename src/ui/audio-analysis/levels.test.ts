import { describe, expect, it } from "vitest";
import { balanceDb, clipping, correlation, dcOffsetDb, realBitDepth, samplePeakDb, waveform } from "./levels.js";

function noise(n: number, bits: number, seed = 1): Float32Array {
  const out = new Float32Array(n);
  let s = seed;
  const max = 2 ** (bits - 1);
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (Math.floor((s / 2 ** 32) * 2 * max) - max) / max;
  }
  return out;
}

describe("realBitDepth", () => {
  it("sees 16-bit values inside a 24-bit claim", () => {
    expect(realBitDepth([noise(5000, 16)], 24)).toBe(16);
  });
  it("keeps 24 for true 24-bit noise", () => {
    expect(realBitDepth([noise(5000, 24)], 24)).toBe(24);
  });
  it("returns the claim for silence and empty input", () => {
    expect(realBitDepth([new Float32Array(100)], 24)).toBe(24);
    expect(realBitDepth([], 16)).toBe(16);
  });
});

describe("peaks, clipping, DC, balance, correlation", () => {
  it("reports the sample peak", () => {
    expect(samplePeakDb([Float32Array.of(0.1, -0.5, 0.25)])).toBeCloseTo(-6.02, 1);
    expect(samplePeakDb([new Float32Array(4)])).toBe(-140);
  });

  it("counts runs of clipped samples", () => {
    const sq = new Float32Array(100);
    for (let i = 0; i < 100; i++) sq[i] = Math.floor(i / 10) % 2 === 0 ? 1 : -1;
    expect(clipping([sq])).toEqual({ runs: 10, samples: 100 });
    expect(clipping([Float32Array.of(1, 1, 0, 1, 1, 1)])).toEqual({ runs: 1, samples: 3 });
    expect(clipping([new Float32Array(10)])).toEqual({ runs: 0, samples: 0 });
  });

  it("measures DC offset", () => {
    const dc = new Float32Array(1000).fill(0.01);
    expect(dcOffsetDb([dc, new Float32Array(1000)])[0]).toBeCloseTo(-40, 3);
    expect(dcOffsetDb([dc, new Float32Array(1000)])[1]).toBe(-140);
    expect(dcOffsetDb([new Float32Array(0)])).toEqual([-140]);
  });

  it("measures balance", () => {
    const a = noise(1000, 16);
    const half = a.map((v) => v / 2);
    expect(balanceDb([a, half])).toBeCloseTo(6.02, 1);
    expect(balanceDb([a])).toBe(0);
    expect(balanceDb([new Float32Array(5), new Float32Array(5)])).toBe(0);
  });

  it("measures correlation", () => {
    const a = noise(1000, 16);
    expect(correlation([a, a])).toBeCloseTo(1);
    expect(correlation([a, a.map((v) => -v)])).toBeCloseTo(-1);
    expect(correlation([a])).toBe(1);
    expect(correlation([new Float32Array(10), new Float32Array(10)])).toBe(1);
    expect(correlation([noise(5000, 16, 1), noise(5000, 16, 99)])).toBeLessThan(0.1);
  });
});

describe("waveform", () => {
  it("reduces 10^5 samples to 1000 points", () => {
    const sig = new Float32Array(100000);
    for (let i = 0; i < sig.length; i++) sig[i] = Math.sin(i / 50);
    const w = waveform([sig]);
    expect(w.min.length).toBe(1000);
    expect(w.max.length).toBe(1000);
    expect(Math.max(...w.max)).toBeCloseTo(1, 2);
    expect(Math.min(...w.min)).toBeCloseTo(-1, 2);
    expect(w.max.every((v, i) => v >= w.min[i]!)).toBe(true);
  });
  it("handles fewer samples than points and empty input", () => {
    const w = waveform([Float32Array.of(0.5, -0.5)], 10);
    expect(Math.max(...w.max)).toBe(0.5);
    expect(waveform([], 5).max.length).toBe(5);
  });
});
