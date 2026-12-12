import { describe, expect, it } from "vitest";
import { kWeighting, loudness } from "./loudness.js";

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
  for (const rate of [48000, 44100]) {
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
