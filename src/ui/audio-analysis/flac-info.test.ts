import { describe, expect, it } from "vitest";
import { readFlacInfo } from "./flac-info.js";

function streamInfo(rate: number, bits: number, channels: number, total: number, md5: number[]): Uint8Array {
  const out = new Uint8Array(8 + 34 + 10);
  out.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34]);
  const d = 8;
  out.set([0x10, 0x00, 0x10, 0x00], d); // block sizes 4096
  const hi = BigInt(rate) << 44n | BigInt(channels - 1) << 41n | BigInt(bits - 1) << 36n | BigInt(total);
  for (let i = 0; i < 8; i++) out[d + 10 + i] = Number((hi >> BigInt(56 - 8 * i)) & 0xffn);
  out.set(md5, d + 18);
  return out;
}

describe("readFlacInfo", () => {
  it("reads rate, depth, channels, length and MD5", () => {
    const md5 = Array.from({ length: 16 }, (_, i) => i * 16 + 1);
    const info = readFlacInfo(streamInfo(96000, 24, 2, 5_000_000_000, md5));
    expect(info).toEqual({
      sampleRate: 96000,
      bitsPerSample: 24,
      channels: 2,
      totalSamples: 5_000_000_000,
      md5: md5.map((b) => b.toString(16).padStart(2, "0")).join(""),
    });
  });

  it("gives an empty MD5 when the encoder left it zero", () => {
    expect(readFlacInfo(streamInfo(44100, 16, 2, 1000, new Array(16).fill(0)))?.md5).toBe("");
  });

  it("is undefined for anything else", () => {
    expect(readFlacInfo(new Uint8Array(100))).toBeUndefined();
    expect(readFlacInfo(new Uint8Array(0))).toBeUndefined();
    expect(readFlacInfo(new TextEncoder().encode("ID3 this is an mp3 file with some padding bytes......"))).toBeUndefined();
  });
});
