/**
 * The key handling for Qobuz's CMAF streams.
 *
 * Ported from qbz (github.com/vicrodh/qbz), MIT, (c) 2024 blitzkriegfc
 * (crates/qbz-cmaf/src/crypto.rs).
 */

import { createDecipheriv, createHash, hkdfSync } from "node:crypto";
import { QobuzError } from "../errors.js";

/** The app seed the web player falls back to. */
export const CMAF_FALLBACK_SEED = "abb21364945c0583309667d13ca3d93a";

/** MD5 hex of method, the keys sorted with each key then value, the timestamp, the seed. */
export function cmafRequestSig(
  method: string,
  args: Readonly<Record<string, string>>,
  timestamp: number,
  seed: string,
): string {
  const hash = createHash("md5").update(method);
  for (const key of Object.keys(args).sort()) {
    hash.update(key);
    hash.update(args[key] ?? "");
  }
  return hash.update(String(timestamp)).update(seed).digest("hex");
}

/** The 16-byte session key from the session/start `infos` ("salt_b64url.info_b64url"). */
export function deriveSessionKey(seedHex: string, infos: string): Buffer {
  const parts = infos.split(".");
  const [saltPart, infoPart] = parts;
  if (parts.length < 2 || saltPart === undefined || infoPart === undefined) {
    throw new QobuzError("api-response", "Qobuz session infos are malformed");
  }
  const salt = Buffer.from(saltPart, "base64url");
  const info = Buffer.from(infoPart, "base64url");
  const ikm = Buffer.from(seedHex, "hex");
  return Buffer.from(hkdfSync("sha256", ikm, salt, info, 16));
}

/** The per-track content key from `"qbz-1.<wrapped>.<iv>"`, AES-128-CBC with PKCS7. */
export function unwrapContentKey(sessionKey: Buffer, wrapped: string): Buffer {
  const parts = wrapped.split(".");
  const [, wrappedPart, ivPart] = parts;
  if (parts.length < 3 || wrappedPart === undefined || ivPart === undefined) {
    throw new QobuzError("api-response", "Qobuz content key is malformed");
  }
  const data = Buffer.from(wrappedPart, "base64url");
  const iv = Buffer.from(ivPart, "base64url");
  if (iv.length !== 16) {
    throw new QobuzError("api-response", `Qobuz key IV must be 16 bytes, got ${iv.length}`);
  }
  let key: Buffer;
  try {
    const decipher = createDecipheriv("aes-128-cbc", sessionKey, iv);
    key = Buffer.concat([decipher.update(data), decipher.final()]);
  } catch (error) {
    throw new QobuzError("api-response", "Qobuz content key could not be unwrapped", { cause: error });
  }
  if (key.length !== 16) {
    throw new QobuzError("api-response", `Qobuz content key must be 16 bytes, got ${key.length}`);
  }
  return key;
}

/** One FLAC frame decrypted with AES-128-CTR; the counter block is `iv8` then 8 zero bytes. */
export function decryptFrame(key: Buffer, iv8: Uint8Array, data: Uint8Array): Uint8Array {
  const counter = Buffer.alloc(16);
  counter.set(iv8.subarray(0, 8));
  const decipher = createDecipheriv("aes-128-ctr", key, counter);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}
