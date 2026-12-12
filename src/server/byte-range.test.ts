import { describe, expect, it } from "vitest";

import { parseRange } from "./byte-range.js";

describe("parseRange", () => {
  it("reads the forms of one range", () => {
    expect(parseRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=100-", 1000)).toEqual({ start: 100, end: 999 });
    expect(parseRange("bytes=-500", 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRange("bytes=0-0", 1000)).toEqual({ start: 0, end: 0 });
  });
  it("clips a suffix longer than the file and an end past the size", () => {
    expect(parseRange("bytes=-5000", 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange("bytes=900-5000", 1000)).toEqual({ start: 900, end: 999 });
  });
  it("is unsatisfiable from the size on", () => {
    expect(parseRange("bytes=1000-", 1000)).toBe("unsatisfiable");
    expect(parseRange("bytes=1500-1600", 1000)).toBe("unsatisfiable");
    expect(parseRange("bytes=-0", 1000)).toBe("unsatisfiable");
  });
  it("means the whole file for no header, garbage or several ranges", () => {
    expect(parseRange(undefined, 1000)).toBeUndefined();
    expect(parseRange("garbage", 1000)).toBeUndefined();
    expect(parseRange("bytes=-", 1000)).toBeUndefined();
    expect(parseRange("bytes=5-2", 1000)).toBeUndefined();
    expect(parseRange("items=0-5", 1000)).toBeUndefined();
    expect(parseRange("bytes=0-1,5-6", 1000)).toBeUndefined();
  });
});
