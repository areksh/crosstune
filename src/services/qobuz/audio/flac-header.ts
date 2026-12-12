import type { SegmentEntry } from "./cmaf-parser.js";

const SEEKTABLE = 3;
const POINT_BYTES = 18;
const MAX_BLOCK = 0xffffff;

/**
 * The FLAC header with a SEEKTABLE block added, one seek point per segment, so
 * a browser finds a position in one range request instead of bisecting the
 * file. Offsets are from the first frame (the byte after the last metadata
 * block). A header that already has a SEEKTABLE, or is not a well-formed FLAC
 * header, is returned unchanged.
 */
export function withSeekTable(flacHeader: Uint8Array, segments: readonly SegmentEntry[]): Uint8Array {
  const h = flacHeader;
  if (h.length < 4 || h[0] !== 0x66 || h[1] !== 0x4c || h[2] !== 0x61 || h[3] !== 0x43) return h;
  // Walk the metadata blocks.
  let pos = 4;
  let lastHeaderAt = -1;
  for (;;) {
    if (pos + 4 > h.length) return h;
    const flagged = (h[pos]! & 0x80) !== 0;
    const type = h[pos]! & 0x7f;
    const length = (h[pos + 1]! << 16) | (h[pos + 2]! << 8) | h[pos + 3]!;
    if (type === SEEKTABLE) return h;
    if (pos + 4 + length > h.length) return h;
    lastHeaderAt = pos;
    pos += 4 + length;
    if (flagged) break;
  }
  if (pos !== h.length) return h;

  const points: Buffer[] = [];
  let samples = 0n;
  let bytes = 0n;
  for (const segment of segments) {
    if (segment.sampleCount > 0) {
      const point = Buffer.alloc(POINT_BYTES);
      point.writeBigUInt64BE(samples, 0);
      point.writeBigUInt64BE(bytes, 8);
      // The first frame's sample count in the segment: advisory only.
      point.writeUInt16BE(Math.min(segment.sampleCount, 0xffff), 16);
      points.push(point);
    }
    samples += BigInt(segment.sampleCount);
    bytes += BigInt(segment.byteLength);
  }
  if (points.length === 0 || points.length * POINT_BYTES > MAX_BLOCK) return h;

  const length = points.length * POINT_BYTES;
  const block = Buffer.alloc(4);
  block[0] = 0x80 | SEEKTABLE;
  block.writeUIntBE(length, 1, 3);
  const out = Buffer.concat([h, block, ...points]);
  out[lastHeaderAt] = out[lastHeaderAt]! & 0x7f;
  return new Uint8Array(out.buffer, out.byteOffset, out.length);
}
