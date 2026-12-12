import { describe, expect, it } from "vitest";
import { withSeekTable } from "./flac-header.js";

const SEGMENTS = [
  { byteLength: 100, sampleCount: 4096 },
  { byteLength: 50, sampleCount: 4096 },
  { byteLength: 70, sampleCount: 2000 },
];

function header(...blocks: Array<{ type: number; last?: boolean; body: Buffer }>): Buffer {
  return Buffer.concat([
    Buffer.from("fLaC"),
    ...blocks.map((b) => {
      const head = Buffer.alloc(4);
      head[0] = b.type | (b.last ? 0x80 : 0);
      head.writeUIntBE(b.body.length, 1, 3);
      return Buffer.concat([head, b.body]);
    }),
  ]);
}

const streamInfo = (): Buffer => header({ type: 0, last: true, body: Buffer.alloc(34, 7) });

describe("withSeekTable", () => {
  it("adds a last SEEKTABLE block with a point per segment and clears the previous last flag", () => {
    const out = Buffer.from(withSeekTable(streamInfo(), SEGMENTS));
    expect(out.length).toBe(42 + 4 + 54);
    expect(out[4]).toBe(0x00);
    expect(out.subarray(8, 42).equals(Buffer.alloc(34, 7))).toBe(true);
    expect(out[42]).toBe(0x83);
    expect(out.readUIntBE(43, 3)).toBe(54);
    const point = (i: number) => {
      const at = 46 + i * 18;
      return [out.readBigUInt64BE(at), out.readBigUInt64BE(at + 8), out.readUInt16BE(at + 16)];
    };
    expect(point(0)).toEqual([0n, 0n, 4096]);
    expect(point(1)).toEqual([4096n, 100n, 4096]);
    expect(point(2)).toEqual([8192n, 150n, 2000]);
  });

  it("clamps a frame sample count to 65535 and skips empty segments", () => {
    const out = Buffer.from(withSeekTable(streamInfo(), [{ byteLength: 10, sampleCount: 0 }, { byteLength: 10, sampleCount: 70000 }]));
    expect(out.readUIntBE(43, 3)).toBe(18);
    expect(out.readBigUInt64BE(46)).toBe(0n);
    expect(out.readBigUInt64BE(54)).toBe(10n);
    expect(out.readUInt16BE(62)).toBe(65535);
  });

  it("returns a header that already has a SEEKTABLE unchanged", () => {
    const input = header({ type: 0, body: Buffer.alloc(34) }, { type: 3, last: true, body: Buffer.alloc(18) });
    expect(Buffer.from(withSeekTable(input, SEGMENTS)).equals(input)).toBe(true);
  });

  it("returns anything that is not a well-formed FLAC header unchanged", () => {
    const notFlac = Buffer.from("OggS and more bytes");
    expect(Buffer.from(withSeekTable(notFlac, SEGMENTS)).equals(notFlac)).toBe(true);
    const truncated = streamInfo().subarray(0, 30);
    expect(Buffer.from(withSeekTable(truncated, SEGMENTS)).equals(truncated)).toBe(true);
  });
});
