import type { SegmentEntry } from "./cmaf-parser.js";

export interface SegmentSlice {
  /** 1-based segment number. */
  segment: number;
  /** Bytes to drop from the start of the segment's decrypted data. */
  skip: number;
  /** Bytes to keep after the skip. */
  take: number;
}

/**
 * Which pieces of the served file a byte range needs. The served file is the
 * FLAC header (`headerLength` bytes) followed by each segment's decrypted
 * bytes in order; `endInclusive` is inclusive.
 */
export function slicesFor(
  start: number,
  endInclusive: number,
  headerLength: number,
  segments: readonly SegmentEntry[],
): { header?: { skip: number; take: number }; slices: SegmentSlice[] } {
  const slices: SegmentSlice[] = [];
  let header: { skip: number; take: number } | undefined;
  if (endInclusive < start) return { slices };
  const end = endInclusive + 1; // exclusive
  if (start < headerLength) {
    header = { skip: start, take: Math.min(end, headerLength) - start };
  }
  let offset = headerLength;
  for (let i = 0; i < segments.length; i++) {
    const len = segments[i]!.byteLength;
    const segStart = offset;
    const segEnd = offset + len;
    offset = segEnd;
    if (segEnd <= start) continue;
    if (segStart >= end) break;
    const from = Math.max(start, segStart);
    const to = Math.min(end, segEnd);
    if (to > from) slices.push({ segment: i + 1, skip: from - segStart, take: to - from });
  }
  return header ? { header, slices } : { slices };
}
