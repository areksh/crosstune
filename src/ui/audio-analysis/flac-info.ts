export interface FlacInfo {
  sampleRate: number;
  bitsPerSample: number;
  channels: number;
  totalSamples: number;
  /** Hex of the audio's MD5 signature; "" when the encoder left it all zero. */
  md5: string;
}

/** Reads the STREAMINFO block that must come first in every FLAC file. */
export function readFlacInfo(bytes: Uint8Array): FlacInfo | undefined {
  // "fLaC", a 4-byte block header (type 0 = STREAMINFO), then 34 bytes.
  if (bytes.length < 8 + 34) return undefined;
  if (bytes[0] !== 0x66 || bytes[1] !== 0x4c || bytes[2] !== 0x61 || bytes[3] !== 0x43) return undefined;
  if (((bytes[4] ?? 0) & 0x7f) !== 0) return undefined;
  const length = ((bytes[5] ?? 0) << 16) | ((bytes[6] ?? 0) << 8) | (bytes[7] ?? 0);
  if (length !== 34) return undefined;
  const b = (i: number): number => bytes[8 + i] ?? 0;
  const sampleRate = (b(10) << 12) | (b(11) << 4) | (b(12) >> 4);
  const channels = ((b(12) >> 1) & 7) + 1;
  const bitsPerSample = (((b(12) & 1) << 4) | (b(13) >> 4)) + 1;
  const totalSamples = (b(13) & 0x0f) * 2 ** 32 + ((b(14) << 24) >>> 0) + ((b(15) << 16) | (b(16) << 8) | b(17));
  let md5 = "";
  let any = false;
  for (let i = 18; i < 34; i++) {
    any ||= b(i) !== 0;
    md5 += b(i).toString(16).padStart(2, "0");
  }
  return { sampleRate, bitsPerSample, channels, totalSamples, md5: any ? md5 : "" };
}
