import { describe, expect, it } from "vitest";
import { previewGain, previewWindow } from "./preview.js";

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
