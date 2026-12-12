import { describe, expect, it } from "vitest";
import { decryptSegment, parseInitSegment } from "./cmaf-parser.js";
import { box, cmafSegment, initSegment } from "./cmaf.test-support.js";

describe("parseInitSegment", () => {
  it("reads the header, stream facts and segment table", () => {
    const info = parseInitSegment(initSegment());
    expect(info.flacHeader).toHaveLength(42);
    expect(Buffer.from(info.flacHeader.subarray(0, 4)).toString()).toBe("fLaC");
    expect(info.flacHeader[4]! & 0x80).toBe(0x80);
    expect(info.segments).toEqual([
      { byteLength: 100, sampleCount: 4096 },
      { byteLength: 100, sampleCount: 4096 },
      { byteLength: 100, sampleCount: 4096 },
    ]);
    expect(info.sampleRate).toBe(96000);
    expect(info.bitsPerSample).toBe(24);
    expect(info.channels).toBe(2);
    expect(info.totalSamples).toBe(4096);
  });

  it("throws without the init box", () => {
    expect(() => parseInitSegment(initSegment({ withUuid: false }))).toThrow(/init box/);
  });
});

describe("decryptSegment", () => {
  const key = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

  it("decrypts the flagged frames and appends the trailing bytes", () => {
    const frameA = Buffer.from("first frame, encrypted");
    const frameB = Buffer.from("second frame, plain");
    const trailing = Buffer.from("tail!");
    const segment = cmafSegment(key, [
      { data: frameA, encrypt: true },
      { data: frameB, encrypt: false },
    ], trailing);
    expect(segment.includes(frameA)).toBe(false);

    const out = decryptSegment(segment, key);
    expect(Buffer.from(out).toString()).toBe(
      frameA.toString() + frameB.toString() + trailing.toString(),
    );
  });

  it("throws without the crypto box", () => {
    expect(() => decryptSegment(box("mdat", Buffer.alloc(4)), key)).toThrow(/crypto box/);
  });
});
