import { describe, expect, it } from "vitest";
import { analyse, analysisTransfers, differenceOf } from "./analyse.js";
import { averageSpectrum, findCutoff } from "./spectrum.js";

function sine(rate: number, seconds: number, hz: number, amp: number, phase = 0): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / rate + phase);
  return out;
}

function tones(rate: number, seconds: number, fromHz: number, toHz: number, step: number): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  const count = Math.floor((toHz - fromHz) / step) + 1;
  for (let t = 0; t < count; t++) {
    const hz = fromHz + t * step;
    for (let i = 0; i < out.length; i++) out[i] = out[i]! + (0.8 / count) * Math.sin((2 * Math.PI * hz * i) / rate + t);
  }
  return out;
}

describe("analyse", () => {
  it("runs every measurement on a 1 kHz stereo sine", () => {
    const rate = 48000;
    const left = sine(rate, 6, 1000, 0.5);
    const right = sine(rate, 6, 1000, 0.5, 0.3);
    const a = analyse([left, right], rate, 24);
    expect(a.sampleRate).toBe(rate);
    expect(a.channels).toBe(2);
    expect(a.seconds).toBeCloseTo(6);
    // The spectrogram is of the mid channel and peaks at 1 kHz.
    const column = Math.floor(a.spectrogram.columns / 2) * a.spectrogram.bins;
    let peak = 0;
    for (let k = 0; k < a.spectrogram.bins; k++) if (a.spectrogram.db[column + k]! > a.spectrogram.db[column + peak]!) peak = k;
    expect(peak * a.spectrogram.binHz).toBeGreaterThan(950);
    expect(peak * a.spectrogram.binHz).toBeLessThan(1050);
    // So does the average spectrum; the cutoff is findCutoff's own answer.
    let avgPeak = 0;
    for (let k = 0; k < a.average.db.length; k++) if (a.average.db[k]! > a.average.db[avgPeak]!) avgPeak = k;
    expect(avgPeak * a.average.binHz).toBeGreaterThan(950);
    expect(avgPeak * a.average.binHz).toBeLessThan(1050);
    expect(a.cutoff).toEqual(findCutoff(averageSpectrum([left, right], rate)));
    expect(Number.isFinite(a.loudness.integratedLufs)).toBe(true);
    expect(Number.isFinite(a.loudness.truePeakDb)).toBe(true);
    expect(typeof a.dr).toBe("number");
    expect(Number.isFinite(a.dr)).toBe(true);
    expect(a.samplePeakDb).toBeCloseTo(-6.02, 1);
    expect(a.realBits).toBe(24);
    expect(a.clipping).toEqual({ runs: 0, samples: 0 });
    expect(a.dcOffsetDb).toHaveLength(2);
    expect(Math.abs(a.balanceDb)).toBeLessThan(0.1);
    expect(a.correlation).toBeGreaterThan(0.9);
    expect(a.waveform.min.length).toBe(a.waveform.max.length);
    expect(a.waveform.max[10]!).toBeCloseTo(0.5, 1);
  });

  it("finds where content stops", () => {
    const rate = 44100;
    const wide = tones(rate, 3, 500, 8000, 250);
    const a = analyse([wide, wide], rate, 16);
    expect(a.cutoff.hz).toBeGreaterThan(7700);
    expect(a.cutoff.hz).toBeLessThan(8400);
  });

  it("reports each step it takes", () => {
    const steps: string[] = [];
    analyse([sine(44100, 1, 440, 0.3)], 44100, 16, (step) => steps.push(step));
    expect(steps.length).toBeGreaterThan(3);
    expect(new Set(steps).size).toBe(steps.length);
  });

  it("survives silence and an empty song", () => {
    const silent = analyse([new Float32Array(44100), new Float32Array(44100)], 44100, 16);
    expect(silent.loudness.integratedLufs).toBe(-Infinity);
    expect(silent.cutoff).toEqual({ hz: 0, cliff: false });
    const empty = analyse([], 44100, 16);
    expect(empty.channels).toBe(0);
    expect(empty.seconds).toBe(0);
  });

  it("lists the buffers to transfer back, each once", () => {
    const a = analyse([sine(44100, 1, 440, 0.3)], 44100, 16);
    const buffers = analysisTransfers(a);
    expect(buffers).toContain(a.spectrogram.db.buffer);
    expect(buffers).toContain(a.waveform.min.buffer);
    expect(new Set(buffers).size).toBe(buffers.length);
  });
});

describe("differenceOf", () => {
  it("lines up a delayed, quieter copy and nulls it", () => {
    const rate = 8000;
    const noise = new Float32Array(rate * 4);
    let seed = 7;
    for (let i = 0; i < noise.length; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      noise[i] = (seed / 2147483648 - 0.5) * 0.5;
    }
    const delay = 400;
    const b = new Float32Array(noise.length);
    for (let i = delay; i < b.length; i++) b[i] = noise[i - delay]! * 0.5;
    const d = differenceOf([noise], [b], rate, -20, -26.02);
    expect(d.offset).toBe(delay);
    expect(d.gainB).toBeCloseTo(2, 2);
    expect(d.residualDb).toBeLessThan(-40);
    expect(d.channels).toHaveLength(1);
    expect(d.spectrogram.columns).toBeGreaterThan(0);
    expect(d.sampleRate).toBe(rate);
  });

  it("keeps gain 1 when a loudness is not finite", () => {
    const a = [sine(8000, 1, 300, 0.2)];
    const d = differenceOf(a, a, 8000, -Infinity, -20);
    expect(d.gainB).toBe(1);
    expect(d.residualDb).toBe(-140);
  });
});
