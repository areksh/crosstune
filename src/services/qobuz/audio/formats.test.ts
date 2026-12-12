import { describe, expect, it } from "vitest";
import { FORMAT_ID, deliveredLabel, stepDown } from "./formats.js";

describe("stepDown", () => {
  it("lists the format ids from the highest allowed downwards", () => {
    expect(FORMAT_ID["24/192"]).toBe(27);
    expect(stepDown("24/192")).toEqual([27, 7, 6, 5]);
    expect(stepDown("24/96")).toEqual([7, 6, 5]);
    expect(stepDown("16/44.1")).toEqual([6, 5]);
    expect(stepDown("mp3")).toEqual([5]);
  });
});

describe("deliveredLabel", () => {
  it("names the three shapes", () => {
    expect(deliveredLabel({ mimeType: "audio/flac", bitDepth: 24, samplingRate: 96 })).toBe("FLAC 24/96");
    expect(deliveredLabel({ mimeType: "audio/flac", bitDepth: 16, samplingRate: 44.1 })).toBe("FLAC 16/44.1");
    expect(deliveredLabel({ mimeType: "audio/mpeg" })).toBe("MP3 320");
  });
});
