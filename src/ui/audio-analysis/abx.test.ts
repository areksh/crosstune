import { describe, expect, it } from "vitest";
import { abxPValue, abxTrials } from "./abx.js";

describe("abxPValue", () => {
  it("matches known binomial tails", () => {
    expect(abxPValue(12, 16)).toBeCloseTo(0.0384, 4);
    expect(abxPValue(8, 16)).toBeCloseTo(0.598, 3);
  });
  it("rejects bad trial counts and rounds correct", () => {
    expect(() => abxPValue(1, -1)).toThrow(RangeError);
    expect(() => abxPValue(1, 2.5)).toThrow(RangeError);
    expect(abxPValue(11.6, 16)).toBeCloseTo(abxPValue(12, 16), 12);
  });
  it("edges and large trial counts", () => {
    expect(abxPValue(0, 10)).toBe(1);
    expect(abxPValue(11, 10)).toBe(0);
    expect(abxPValue(100, 100)).toBeCloseTo(2 ** -100, 40);
    expect(abxPValue(50, 100)).toBeGreaterThan(0.5);
  });
});

describe("abxTrials", () => {
  it("picks A below 0.5 and B otherwise", () => {
    const values = [0.1, 0.5, 0.49, 0.9];
    let i = 0;
    expect(abxTrials(4, () => values[i++]!)).toEqual(["A", "B", "A", "B"]);
    expect(abxTrials(0, Math.random)).toEqual([]);
  });
});
