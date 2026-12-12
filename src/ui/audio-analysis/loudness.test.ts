import { describe, expect, it } from "vitest";
import { kWeighting, loudness, oversamplingFactor } from "./loudness.js";

function sine(freq: number, rate: number, seconds: number, amp: number, phase = 0): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate + phase);
  return out;
}
const dbfs = (db: number) => 10 ** (db / 20);

describe("kWeighting", () => {
  it("matches the standard's 48 kHz table", () => {
    const { shelf, highpass } = kWeighting(48000);
    const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);
    close(shelf.b[0], 1.53512485958697);
    close(shelf.b[1], -2.69169618940638);
    close(shelf.b[2], 1.19839281085285);
    close(shelf.a[0], -1.69065929318241);
    close(shelf.a[1], 0.73248077421585);
    close(highpass.a[0], -1.99004745483398);
    close(highpass.a[1], 0.99007225036621);
    expect(highpass.b).toEqual([1, -2, 1]);
  });
});

describe("loudness", () => {
  for (const rate of [48000, 44100, 192000]) {
    it(`reads -23 and -33 LUFS for stereo 1 kHz sines at ${rate} Hz`, () => {
      for (const level of [-23, -33]) {
        const s = sine(1000, rate, 20, dbfs(level));
        const r = loudness([s, s], rate);
        expect(r.integratedLufs).toBeGreaterThan(level - 0.1);
        expect(r.integratedLufs).toBeLessThan(level + 0.1);
      }
    });
  }

  it("finds the true peak of a fs/4 sine 3 dB above its samples", () => {
    const s = sine(12000, 48000, 1, 0.5, Math.PI / 4);
    let sample = 0;
    for (const v of s) sample = Math.max(sample, Math.abs(v));
    const sampleDb = 20 * Math.log10(sample);
    const { truePeakDb } = loudness([s], 48000);
    expect(Math.abs(truePeakDb - (sampleDb + 3.01))).toBeLessThan(0.2);
  });

  it("still finds a late peak after a loud early transient (skip path)", () => {
    const s = new Float32Array(48000 * 2);
    s[100] = 0.9;
    for (let i = 20000; i < s.length; i++) s[i] = 0.05 * Math.sin(i * 0.3);
    // an inter-sample peak straddling a 16-sample block edge: two equal samples
    s[60000] = 0.5;
    s[60001] = 0.5;
    const early = loudness([s.slice(0, 20000)], 48000).truePeakDb;
    expect(early).toBeGreaterThanOrEqual(20 * Math.log10(0.9) - 1e-6);
    const late = new Float32Array(48000);
    late[500] = 0.2;
    late[16 * 40 - 1] = 0.5;
    late[16 * 40] = 0.5;
    const tp = loudness([late], 48000).truePeakDb;
    expect(tp).toBeGreaterThan(20 * Math.log10(0.5) + 0.5); // above the sample peak
    expect(tp).toBeLessThan(20 * Math.log10(0.5) + 3.5);
    // the loud transient comes first, quieter material after, peak still found
    const mixed = new Float32Array(48000);
    mixed[10] = 0.9;
    mixed[40000] = 0.95;
    expect(loudness([mixed], 48000).truePeakDb).toBeGreaterThanOrEqual(20 * Math.log10(0.95) - 1e-6);
  });

  it("scales the oversampling with the sample rate", () => {
    expect([44100, 48000, 88200, 96000, 176400, 192000].map(oversamplingFactor)).toEqual([4, 4, 2, 2, 1, 1]);
  });

  it("still reconstructs a fs/4 sine 3 dB over its samples with 2x at 96 kHz", () => {
    const s = sine(24000, 96000, 1, 0.5, Math.PI / 4);
    const sampleDb = 20 * Math.log10(s.reduce((m, v) => Math.max(m, Math.abs(v)), 0));
    const { truePeakDb } = loudness([s], 96000);
    expect(Math.abs(truePeakDb - (sampleDb + 3.01))).toBeLessThan(0.2);
  });

  it("is the sample peak at 192 kHz", () => {
    const s = sine(48000, 192000, 1, 0.5, Math.PI / 4);
    const sampleDb = 20 * Math.log10(s.reduce((m, v) => Math.max(m, Math.abs(v)), 0));
    expect(loudness([s], 192000).truePeakDb).toBeCloseTo(sampleDb, 10);
  });

  it("measures a 10 LU range for 10 s at -20 dBFS then 10 s at -30 dBFS", () => {
    const rate = 48000;
    const a = sine(1000, rate, 10, dbfs(-20));
    const b = sine(1000, rate, 10, dbfs(-30));
    const s = new Float32Array(a.length + b.length);
    s.set(a);
    s.set(b, a.length);
    const { rangeLu } = loudness([s, s], rate);
    expect(Math.abs(rangeLu - 10)).toBeLessThan(1);
  });

  it("gives -Infinity and 0 for silence and for too-short input", () => {
    const silent = loudness([new Float32Array(48000 * 5)], 48000);
    expect(silent.integratedLufs).toBe(-Infinity);
    expect(silent.rangeLu).toBe(0);
    expect(silent.truePeakDb).toBe(-140);
    const short = loudness([sine(1000, 48000, 0.2, 0.5)], 48000);
    expect(short.integratedLufs).toBe(-Infinity);
    expect(loudness([], 48000).integratedLufs).toBe(-Infinity);
  });
});
