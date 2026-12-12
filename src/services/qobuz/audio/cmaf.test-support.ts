/**
 * Synthetic Qobuz CMAF data for tests: an init segment with its segment table,
 * encrypted audio segments, and a content key wrapped as `file/url` answers it.
 */

import { createCipheriv } from "node:crypto";
import { deriveSessionKey } from "./cmaf-crypto.js";

export const INIT_UUID = Buffer.from("c7c75df0fdd951e98fc22971e4acf8d2", "hex");
export const SEGMENT_UUID = Buffer.from("3b42129256f35f75923663b69a1f52b2", "hex");

export const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

export const u16 = (n: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};

export const box = (type: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(8 + body.length), Buffer.from(type, "latin1"), body]);
};

export const b64u = (b: Uint8Array): string => Buffer.from(b).toString("base64url");

/**
 * An init segment: a 42-byte FLAC header (after some junk), the stream facts
 * and a segment table of `segmentLengths` (decrypted bytes), 4096 samples each.
 */
export function initSegment(
  options: { withUuid?: boolean; segmentLengths?: number[]; sampleRate?: number; bitsPerSample?: number } = {},
): Buffer {
  const { withUuid = true, segmentLengths = [100, 100, 100], sampleRate = 96000, bitsPerSample = 24 } = options;
  const streamInfo = Buffer.alloc(38, 7);
  streamInfo[0] = 0; // not yet flagged last
  streamInfo.writeUIntBE(34, 1, 3); // STREAMINFO block length
  const raw = Buffer.concat([Buffer.from("junk"), Buffer.from("fLaC"), streamInfo]);
  const payload = Buffer.concat([
    u32(0), u32(1), u32(2), // version, track, file
    u32(sampleRate),
    Buffer.from([bitsPerSample, 2, 0, 0]),
    Buffer.from([0, 0, 0, 0, 0x10, 0x00]), // 4096 total samples, 6 bytes
    u16(raw.length), raw,
    Buffer.from([2, 9, 9]), // key id
    u16(segmentLengths.length),
    ...segmentLengths.map((length) => Buffer.concat([u32(length), u32(4096)])),
  ]);
  return Buffer.concat([box("ftyp", Buffer.from("isom")), box(withUuid ? "uuid" : "free", INIT_UUID, payload)]);
}

/** The FLAC header `parseInitSegment` gives back for {@link initSegment}. */
export function initHeader(): Buffer {
  const header = Buffer.concat([Buffer.from("fLaC"), Buffer.alloc(38, 7)]);
  header[4] = 0x80;
  header.writeUIntBE(34, 5, 3);
  return header;
}

/**
 * An audio segment: `frames` in a crypto box (those marked `encrypt` under
 * AES-128-CTR with `key` and a per-frame iv), then `trailing` unencrypted bytes
 * at the end of `mdat`. Decrypted, it is the frames and the trailing bytes in order.
 */
export function cmafSegment(
  key: Buffer,
  frames: readonly { data: Buffer; encrypt: boolean }[],
  trailing: Buffer = Buffer.alloc(0),
): Buffer {
  const bodies: Buffer[] = [];
  const entries: Buffer[] = [];
  frames.forEach((frame, i) => {
    const iv8 = Buffer.from([i + 1, 8, 7, 6, 5, 4, 3, 2]);
    let body = frame.data;
    if (frame.encrypt) {
      const c = createCipheriv("aes-128-ctr", key, Buffer.concat([iv8, Buffer.alloc(8)]));
      body = Buffer.concat([c.update(frame.data), c.final()]);
    }
    bodies.push(body);
    entries.push(Buffer.concat([u32(body.length), u16(0), u16(frame.encrypt ? 1 : 0), iv8]));
  });
  const table = Buffer.concat(entries);
  const n = frames.length;
  const uuidSize = 8 + 16 + 4 + 4 + 1 + 3 + table.length;
  // The data offset counts from the start of the uuid box: past it and mdat's header.
  const uuidBox = box(
    "uuid", SEGMENT_UUID, u32(0), u32(uuidSize + 8),
    Buffer.from([8, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]), table,
  );
  return Buffer.concat([box("moof", Buffer.alloc(4)), uuidBox, box("mdat", ...bodies, trailing)]);
}

/** `contentKey` wrapped as `file/url` answers it, for a session started with `infos` under `seed`. */
export function wrappedKey(seed: string, infos: string, contentKey: Buffer): string {
  const session = deriveSessionKey(seed, infos);
  const iv = Buffer.from("fedcba9876543210");
  const c = createCipheriv("aes-128-cbc", session, iv);
  const wrapped = Buffer.concat([c.update(contentKey), c.final()]);
  return `qbz-1.${b64u(wrapped)}.${b64u(iv)}`;
}
