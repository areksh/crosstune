/**
 * The init segment and the audio segments of Qobuz's CMAF streams.
 *
 * Ported from qbz (github.com/vicrodh/qbz), MIT, (c) 2024 blitzkriegfc
 * (crates/qbz-cmaf/src/parser.rs).
 */

import { QobuzError } from "../errors.js";
import { decryptFrame } from "./cmaf-crypto.js";

const QBZ_INIT_UUID = Buffer.from("c7c75df0fdd951e98fc22971e4acf8d2", "hex");
const QBZ_SEGMENT_UUID = Buffer.from("3b42129256f35f75923663b69a1f52b2", "hex");
const FLAC_MAGIC = Buffer.from("fLaC");
/** fLaC (4) + STREAMINFO block header (4) + STREAMINFO data (34). */
const FLAC_HEADER_LENGTH = 42;

export interface SegmentEntry {
  /** Bytes of this segment's decrypted FLAC frame data. */
  byteLength: number;
  sampleCount: number;
}

export interface InitInfo {
  flacHeader: Uint8Array;
  /** Segments 1..n, in order. */
  segments: SegmentEntry[];
  sampleRate: number;
  bitsPerSample: number;
  channels: number;
  totalSamples: number;
}

const bad = (message: string): QobuzError => new QobuzError("api-response", message);

/** Size of the box at `pos`, 0 when it is not a usable one (qbz `read_box_size`). */
function boxSize(data: Uint8Array, view: DataView, pos: number): number {
  if (pos + 8 > data.length) return 0;
  const size = view.getUint32(pos);
  if (size === 0) return data.length - pos;
  if (size < 8) return 0;
  return size;
}

function viewOf(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function typeAt(data: Uint8Array, pos: number): string {
  return Buffer.from(data.subarray(pos + 4, pos + 8)).toString("latin1");
}

/** The first top-level uuid box with `uuid`: where its payload starts and its box ends. */
function findUuidBox(data: Uint8Array, uuid: Buffer): { start: number; end: number } | undefined {
  const view = viewOf(data);
  let pos = 0;
  while (pos + 8 <= data.length) {
    const size = boxSize(data, view, pos);
    if (size < 8 || pos + size > data.length) break;
    if (typeAt(data, pos) === "uuid" && pos + 24 <= data.length) {
      if (Buffer.from(data.subarray(pos + 8, pos + 24)).equals(uuid)) {
        return { start: pos + 24, end: pos + size };
      }
    }
    pos += size;
  }
  return undefined;
}

export function parseInitSegment(data: Uint8Array): InitInfo {
  const found = findUuidBox(data, QBZ_INIT_UUID);
  if (!found) throw bad("Qobuz init segment: init box not found");
  const payload = data.subarray(found.start, found.end);
  if (payload.length < 28) throw bad("Qobuz init segment: init box too short");
  const view = viewOf(payload);

  // 4 version, 4 track id, 4 file id, then the stream facts.
  const sampleRate = view.getUint32(12);
  const bitsPerSample = payload[16] ?? 0;
  const channels = payload[17] ?? 0;
  const totalSamples = view.getUint16(20) * 2 ** 32 + view.getUint32(22);

  let a = 26;
  const rawLength = view.getUint16(a);
  a += 2;
  const raw = Buffer.from(payload.subarray(a, a + rawLength));
  a += rawLength;

  const flacPos = raw.indexOf(FLAC_MAGIC);
  if (flacPos < 0) throw bad("Qobuz init segment: FLAC header not found");
  if (flacPos + FLAC_HEADER_LENGTH > raw.length) throw bad("Qobuz init segment: FLAC header truncated");
  const flacHeader = Uint8Array.from(raw.subarray(flacPos, flacPos + FLAC_HEADER_LENGTH));
  // The STREAMINFO block is the last metadata block.
  flacHeader[4] = (flacHeader[4] ?? 0) | 0x80;

  const segments: SegmentEntry[] = [];
  if (a + 1 <= payload.length) {
    a += 1 + (payload[a] ?? 0); // key id
    if (a + 2 <= payload.length) {
      const count = view.getUint16(a);
      a += 2;
      for (let i = 0; i < count && a + 8 <= payload.length; i++) {
        segments.push({ byteLength: view.getUint32(a), sampleCount: view.getUint32(a + 4) });
        a += 8;
      }
    }
  }
  return { flacHeader, segments, sampleRate, bitsPerSample, channels, totalSamples };
}

/**
 * One audio segment's frames decrypted (a frame whose flags are non-zero is
 * encrypted), followed by the unencrypted bytes after the last frame up to the
 * end of `mdat`.
 */
export function decryptSegment(data: Uint8Array, key: Buffer): Uint8Array {
  const view = viewOf(data);
  let boxStart: number | undefined;
  let mdatEnd = data.length;
  let pos = 0;
  while (pos + 8 <= data.length) {
    const size = boxSize(data, view, pos);
    if (size < 8 || pos + size > data.length) break;
    const type = typeAt(data, pos);
    if (type === "uuid" && pos + 24 <= data.length) {
      if (Buffer.from(data.subarray(pos + 8, pos + 24)).equals(QBZ_SEGMENT_UUID)) boxStart = pos;
    } else if (type === "mdat") {
      mdatEnd = pos + size;
    }
    pos += size;
  }
  if (boxStart === undefined) throw bad("Qobuz segment: crypto box not found");

  // After the 8-byte header and 16-byte uuid: 4 version, 4 data offset (from the
  // box start), 1 iv size, 3 frame count, then per frame 4 size, 2 skipped,
  // 2 flags and the iv.
  const base = boxStart + 24;
  if (base + 12 > data.length) throw bad("Qobuz segment: crypto box too short");
  let a = base + 4;
  let dataPos = boxStart + view.getUint32(a);
  a += 4;
  const ivSize = data[a] ?? 0;
  a += 1;
  const frameCount = ((data[a] ?? 0) << 16) | ((data[a + 1] ?? 0) << 8) | (data[a + 2] ?? 0);
  a += 3;
  const entrySize = 8 + ivSize;
  if (a + frameCount * entrySize > data.length) throw bad("Qobuz segment: crypto box truncated");

  const out: Uint8Array[] = [];
  for (let i = 0; i < frameCount; i++) {
    const size = view.getUint32(a);
    const flags = view.getUint16(a + 6);
    const iv = new Uint8Array(8);
    iv.set(data.subarray(a + 8, a + 8 + Math.min(ivSize, 8)));
    a += entrySize;
    const frameEnd = dataPos + size;
    if (frameEnd > data.length) throw bad("Qobuz segment: frame overruns the segment");
    const frame = data.subarray(dataPos, frameEnd);
    out.push(flags !== 0 ? decryptFrame(key, iv, frame) : frame);
    dataPos = frameEnd;
  }
  if (dataPos < mdatEnd && mdatEnd <= data.length) out.push(data.subarray(dataPos, mdatEnd));
  return Buffer.concat(out);
}
