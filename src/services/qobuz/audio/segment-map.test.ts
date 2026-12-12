import { describe, expect, it } from "vitest";
import { slicesFor } from "./segment-map.js";

const segs = [
  { byteLength: 100, sampleCount: 1 },
  { byteLength: 50, sampleCount: 1 },
  { byteLength: 70, sampleCount: 1 },
];
const H = 20; // file: header 0-19, seg1 20-119, seg2 120-169, seg3 170-239

describe("slicesFor", () => {
  it("a range inside the header touches no segment", () => {
    expect(slicesFor(5, 10, H, segs)).toEqual({ header: { skip: 5, take: 6 }, slices: [] });
  });
  it("header plus the first segment's start", () => {
    expect(slicesFor(10, 29, H, segs)).toEqual({
      header: { skip: 10, take: 10 },
      slices: [{ segment: 1, skip: 0, take: 10 }],
    });
  });
  it("spans segments 2-3 with partial skip and take", () => {
    expect(slicesFor(130, 199, H, segs)).toEqual({
      slices: [
        { segment: 2, skip: 10, take: 40 },
        { segment: 3, skip: 0, take: 30 },
      ],
    });
  });
  it("the last byte", () => {
    expect(slicesFor(239, 239, H, segs)).toEqual({ slices: [{ segment: 3, skip: 69, take: 1 }] });
  });
});
