import { describe, expect, it } from "vitest";
import { drScore } from "./dr.js";

const RATE = 48000;
const BLOCK = RATE * 3;

function blocks(amps: number[]): Float32Array {
  const out = new Float32Array(BLOCK * amps.length);
  amps.forEach((amp, b) => {
    for (let i = 0; i < BLOCK; i++) out[b * BLOCK + i] = amp * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  });
  return out;
}

describe("drScore", () => {
  it("is 0 for a constant-level sine", () => {
    const s = blocks(Array(6).fill(0.5));
    expect(drScore([s, s], RATE)).toBe(0);
  });

  it("is 0 for silence", () => {
    expect(drScore([new Float32Array(BLOCK * 2)], RATE)).toBe(0);
  });

  it("compares the second-highest peak with the RMS of the loudest 20 % of blocks", () => {
    const quiet = 0.05;
    const loud = quiet * 10 ** (10 / 20);
    const s = blocks([quiet, quiet, quiet, quiet, quiet, quiet, quiet, quiet, loud, loud]);
    s[10] = 0.4; // a spike in a quiet block: the second-highest peak
    s[BLOCK * 9 + 10] = loud * 10 ** (12 / 20); // +12 dB over the loud level: the highest
    // Top 20 % of 10 blocks = the two loud ones (RMS x sqrt 2 = their amplitude).
    // Peaks, highest first: loud*3.98 = 0.63, 0.4, loud = 0.158...; second = 0.4.
    const expected = Math.round(20 * Math.log10(0.4 / loud));
    expect(expected).toBe(8);
    expect(drScore([s], RATE)).toBe(expected);
  });
});
