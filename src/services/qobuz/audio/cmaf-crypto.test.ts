import { createCipheriv, createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cmafRequestSig, decryptFrame, deriveSessionKey, unwrapContentKey } from "./cmaf-crypto.js";

const TEST_SEED = "00112233445566778899aabbccddeeff";
const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");

describe("cmafRequestSig", () => {
  it("is the MD5 of method, sorted key+value pairs, timestamp and seed (qbz test vector)", () => {
    const sig = cmafRequestSig("sessionstart", { profile: "qbz-1" }, 1775500000, TEST_SEED);
    expect(sig).toHaveLength(32);
    expect(sig).toBe(cmafRequestSig("sessionstart", { profile: "qbz-1" }, 1775500000, TEST_SEED));
    const expected = createHash("md5")
      .update("sessionstartprofileqbz-11775500000" + TEST_SEED)
      .digest("hex");
    expect(sig).toBe(expected);
  });

  it("sorts the keys", () => {
    const a = cmafRequestSig("m", { b: "2", a: "1" }, 5, "s");
    expect(a).toBe(createHash("md5").update("ma1b25s").digest("hex"));
  });
});

describe("decryptFrame", () => {
  it("round-trips AES-128-CTR with the iv followed by 8 zero bytes", () => {
    const key = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const iv8 = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const plain = Buffer.from("Hello FLAC frame data here!");
    const iv16 = Buffer.concat([Buffer.from(iv8), Buffer.alloc(8)]);
    const c = createCipheriv("aes-128-ctr", key, iv16);
    const enc = Buffer.concat([c.update(plain), c.final()]);
    expect(enc.equals(plain)).toBe(false);
    expect(Buffer.from(decryptFrame(key, iv8, enc)).equals(plain)).toBe(true);
  });
});

describe("deriveSessionKey", () => {
  it("throws on infos without a dot", () => {
    expect(() => deriveSessionKey(TEST_SEED, "no_dot_here")).toThrow();
  });

  it("derives 16 bytes deterministically from salt and info", () => {
    const infos = `${b64u(Buffer.from("salt"))}.${b64u(Buffer.from("info"))}`;
    const k = deriveSessionKey(TEST_SEED, infos);
    expect(k).toHaveLength(16);
    expect(k.equals(deriveSessionKey(TEST_SEED, infos))).toBe(true);
    const other = `${b64u(Buffer.from("salt2"))}.${b64u(Buffer.from("info"))}`;
    expect(k.equals(deriveSessionKey(TEST_SEED, other))).toBe(false);
  });
});

describe("unwrapContentKey", () => {
  it("throws on another shape", () => {
    expect(() => unwrapContentKey(Buffer.alloc(16), "only.two")).toThrow();
  });

  it("gives back a wrapped key", () => {
    const session = deriveSessionKey(TEST_SEED, `${b64u(Buffer.from("s"))}.${b64u(Buffer.from("i"))}`);
    const content = Buffer.from("0123456789abcdef");
    const iv = Buffer.from("fedcba9876543210");
    const c = createCipheriv("aes-128-cbc", session, iv);
    const wrapped = Buffer.concat([c.update(content), c.final()]);
    const str = `qbz-1.${b64u(wrapped)}.${b64u(iv)}`;
    expect(unwrapContentKey(session, str).equals(content)).toBe(true);
  });

  it("throws on a wrong iv length", () => {
    expect(() => unwrapContentKey(Buffer.alloc(16), `qbz-1.${b64u(Buffer.alloc(16))}.${b64u(Buffer.alloc(8))}`)).toThrow();
  });
});
