import { describe, expect, it } from "vitest";
import { previewGain, previewWindow, previewWindows } from "./preview.js";

describe("previewWindow", () => {
  it("plays from the start offset", () => expect(previewWindow(240, 30, 10)).toEqual({ from: 30, to: 40 }));
  it("starts at 0 for a song too short", () => expect(previewWindow(35, 30, 10)).toEqual({ from: 0, to: 10 }));
  it("uses the offset when the length is unknown", () => expect(previewWindow(undefined, 30, 10)).toEqual({ from: 30, to: 40 }));
});

describe("previewGain", () => {
  const w = { from: 30, to: 40 };
  it("fades in and out", () => {
    expect(previewGain(30, w)).toBe(0);
    expect(previewGain(30.15, w)).toBeCloseTo(0.5);
    expect(previewGain(35, w)).toBe(1);
    expect(previewGain(39.85, w)).toBeCloseTo(0.5);
    expect(previewGain(40, w)).toBe(0);
  });
  it("is 0 outside the window", () => {
    expect(previewGain(10, w)).toBe(0);
    expect(previewGain(50, w)).toBe(0);
  });
});

describe("previewWindows", () => {
  const w = (from: number, to: number) => ({ from, to });
  it("spreads the snippets from the start", () => expect(previewWindows(240, 30, 10, 3, 30)).toEqual([w(30, 40), w(60, 70), w(90, 100)]));
  it("takes many short snippets", () => {
    const ws = previewWindows(240, 30, 2, 10, 10);
    expect(ws).toHaveLength(10);
    expect(ws[0]).toEqual(w(30, 32));
    expect(ws[9]).toEqual(w(120, 122));
  });
  it("drops what ends past the song", () => expect(previewWindows(75, 30, 10, 3, 30)).toEqual([w(30, 40), w(60, 70)]));
  it("plays one snippet from 0 when none fits", () => {
    expect(previewWindows(35, 30, 10, 3, 30)).toEqual([w(0, 10)]);
    expect(previewWindows(6, 30, 10, 3, 30)).toEqual([w(0, 6)]);
  });
  it("takes them all when the length is unknown", () => expect(previewWindows(undefined, 30, 10, 3, 30)).toEqual([w(30, 40), w(60, 70), w(90, 100)]));
  it("plays them back to back when the spacing is below the length", () =>
    expect(previewWindows(240, 30, 10, 3, 5)).toEqual([w(30, 40), w(40, 50), w(50, 60)]));
  it("is today's preview with one snippet", () => expect(previewWindows(240, 30, 10, 1, 30)).toEqual([previewWindow(240, 30, 10)]));
});
