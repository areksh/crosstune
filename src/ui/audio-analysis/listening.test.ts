import { describe, expect, it } from "vitest";
import { abxAnswer, abxCurrent, abxDone, abxScore, alignedPosition, compareKey, levelGains, startAbx } from "./listening.js";

describe("alignedPosition", () => {
  it("moves to the same point in the music", () => {
    // The second song lags the first by 0.5 s: 10 s into the first is 10.5 s into it.
    expect(alignedPosition(10, 0, 0.5, 300)).toBeCloseTo(10.5);
    expect(alignedPosition(10.5, 0.5, 0, 300)).toBeCloseTo(10);
    expect(alignedPosition(10, 0.5, -0.25, 300)).toBeCloseTo(9.25);
  });

  it("stays within the song", () => {
    expect(alignedPosition(0.1, 0, -0.5, 300)).toBe(0);
    expect(alignedPosition(299, 0, 5, 300)).toBe(300);
    expect(alignedPosition(Number.NaN, 0, 0, 300)).toBe(0);
  });
});

describe("levelGains", () => {
  it("brings every song down to the quietest", () => {
    const g = levelGains([-8, -14, -11]);
    expect(g[1]).toBe(1);
    expect(g[0]).toBeCloseTo(10 ** (-6 / 20));
    expect(g[2]).toBeCloseTo(10 ** (-3 / 20));
  });

  it("leaves a song without a loudness at 1 and ignores it", () => {
    expect(levelGains([-Infinity, -10, undefined, -16])).toEqual([1, 10 ** (-6 / 20), 1, 1]);
    expect(levelGains([undefined, undefined])).toEqual([1, 1]);
  });
});

describe("ABX", () => {
  const random = (): (() => number) => {
    const values = [0.1, 0.9, 0.2, 0.8];
    let i = 0;
    return () => values[i++ % values.length]!;
  };

  it("runs the trials and scores them", () => {
    let s = startAbx(4, random());
    expect(abxCurrent(s)).toBe("A");
    expect(abxScore(s)).toEqual({ trial: 1, trials: 4, correct: 0, done: false });
    s = abxAnswer(s, "A");
    expect(abxCurrent(s)).toBe("B");
    s = abxAnswer(s, "A");
    s = abxAnswer(s, "A");
    expect(abxDone(s)).toBe(false);
    s = abxAnswer(s, "B");
    expect(abxDone(s)).toBe(true);
    expect(abxCurrent(s)).toBeUndefined();
    const score = abxScore(s);
    expect(score).toMatchObject({ trial: 4, trials: 4, correct: 3, done: true });
    expect(score.p).toBeCloseTo(5 / 16);
  });

  it("ignores answers after the last trial", () => {
    let s = startAbx(1, () => 0.9);
    s = abxAnswer(s, "B");
    expect(abxAnswer(s, "A")).toBe(s);
  });
});

describe("compareKey", () => {
  const base = { key: "1", code: "Digit1", modifier: false, inField: false, onButton: false };
  it("switches to song n on keys 1-6", () => {
    expect(compareKey(base)).toEqual({ kind: "switch", index: 0 });
    expect(compareKey({ ...base, key: "6", code: "Digit6" })).toEqual({ kind: "switch", index: 5 });
    expect(compareKey({ ...base, key: "7", code: "Digit7" })).toBeUndefined();
  });
  it("plays or stops on Space, but leaves Space to a focused button", () => {
    expect(compareKey({ ...base, key: " ", code: "Space" })).toEqual({ kind: "toggle" });
    expect(compareKey({ ...base, key: " ", code: "Space", onButton: true })).toBeUndefined();
  });
  it("ignores keys in a field or with a modifier", () => {
    expect(compareKey({ ...base, inField: true })).toBeUndefined();
    expect(compareKey({ ...base, modifier: true })).toBeUndefined();
    expect(compareKey({ ...base, key: " ", code: "Space", inField: true })).toBeUndefined();
  });
});
