import { createCipheriv } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptSegment, parseInitSegment } from "./cmaf-parser.js";

const INIT_UUID = Buffer.from("c7c75df0fdd951e98fc22971e4acf8d2", "hex");
const SEGMENT_UUID = Buffer.from("3b42129256f35f75923663b69a1f52b2", "hex");

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};
const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(8 + body.length), Buffer.from(type, "latin1"), body]);
};

function initSegment(withUuid = true): Buffer {
  const streamInfo = Buffer.alloc(38, 7);
  streamInfo[0] = 0; // not yet flagged last
  const raw = Buffer.concat([Buffer.from("junk"), Buffer.from("fLaC"), streamInfo]);
  const payload = Buffer.concat([
    u32(0), u32(1), u32(2), // version, track, file
    u32(96000),
    Buffer.from([24, 2, 0, 0]),
    Buffer.from([0, 0, 0, 0, 0x10, 0x00]), // 4096 total samples, 6 bytes
    u16(raw.length), raw,
    Buffer.from([2, 9, 9]), // key id
    u16(3),
    ...[0, 1, 2].map(() => Buffer.concat([u32(100), u32(4096)])),
  ]);
  return Buffer.concat([box("ftyp", Buffer.from("isom")), box(withUuid ? "uuid" : "free", INIT_UUID, payload)]);
}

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
    expect(() => parseInitSegment(initSegment(false))).toThrow(/init box/);
  });
});

describe("decryptSegment", () => {
  const key = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

  it("decrypts the flagged frames and appends the trailing bytes", () => {
    const frameA = Buffer.from("first frame, encrypted");
    const frameB = Buffer.from("second frame, plain");
    const trailing = Buffer.from("tail!");
    const iv8 = Buffer.from([9, 8, 7, 6, 5, 4, 3, 2]);
    const c = createCipheriv("aes-128-ctr", key, Buffer.concat([iv8, Buffer.alloc(8)]));
    const encA = Buffer.concat([c.update(frameA), c.final()]);

    const entry = (size: number, flags: number, iv: Buffer) =>
      Buffer.concat([u32(size), u16(0), u16(flags), iv]);
    const entries = Buffer.concat([
      entry(frameA.length, 1, iv8),
      entry(frameB.length, 0, Buffer.alloc(8)),
    ]);
    const uuidSize = 8 + 16 + 4 + 4 + 1 + 3 + entries.length;
    const uuidBox = box(
      "uuid", SEGMENT_UUID, u32(0), u32(uuidSize + 8), Buffer.from([8, 0, 0, 2]), entries,
    );
    expect(uuidBox.length).toBe(uuidSize);
    const segment = Buffer.concat([box("moof", Buffer.alloc(4)), uuidBox, box("mdat", encA, frameB, trailing)]);
    // the data offset counts from the uuid box start, so account for the moof box before it
    const moofLength = 12;
    segment.writeUInt32BE(uuidSize + 8, moofLength + 24 + 4);

    const out = decryptSegment(segment, key);
    expect(Buffer.from(out).toString()).toBe(
      frameA.toString() + frameB.toString() + trailing.toString(),
    );
  });

  it("throws without the crypto box", () => {
    expect(() => decryptSegment(box("mdat", Buffer.alloc(4)), key)).toThrow(/crypto box/);
  });
});
