import { describe, expect, it } from "vitest";
import { cacheKey, createLastfmCache, KEPT_MS, SHARDS, UNKNOWN_KEPT_MS, type CacheFiles } from "./cache.js";

const DAY = 86_400_000;

function memoryFiles() {
  const shards = new Map<string, string>();
  let removed = 0;
  const reads: string[] = [];
  const files: CacheFiles = {
    read: (s) => {
      reads.push(s);
      return shards.get(s);
    },
    // The text itself: it changes whenever anyone (another process too) writes the shard.
    stamp: (s) => shards.get(s),
    write: (s, text) => void shards.set(s, text),
    removeAll: () => {
      removed++;
      shards.clear();
    },
  };
  return { files, shards, reads, removed: () => removed };
}

describe("the Last.fm cache", () => {
  it("gives back what was set, until 30 days", () => {
    const { files } = memoryFiles();
    let t = 1_000;
    const cache = createLastfmCache(files, () => t);
    const t0 = t;
    cache.set("k", { a: 1 });
    t = t0 + KEPT_MS - 1;
    expect(cache.get("k")).toEqual({ value: { a: 1 } });
    t = t0 + KEPT_MS + 1;
    expect(cache.get("k")).toBeUndefined();
  });

  it("keeps a not-known answer for 7 days", () => {
    const { files } = memoryFiles();
    let t = 0;
    const cache = createLastfmCache(files, () => t);
    cache.set("k", null);
    t = 6 * DAY;
    expect(cache.get("k")).toEqual({ value: null });
    t = UNKNOWN_KEPT_MS + DAY;
    expect(cache.get("k")).toBeUndefined();
  });

  it("misses a key that was never set", () => {
    const { files } = memoryFiles();
    expect(createLastfmCache(files, () => 0).get("nope")).toBeUndefined();
  });

  it("drops expired entries from a shard when it is written", () => {
    const { files, shards } = memoryFiles();
    let t = 0;
    const cache = createLastfmCache(files, () => t);
    cache.set("old", 1);
    t = KEPT_MS + 5;
    cache.set("old", 2); // same key forces a rewrite of the same shard; use a colliding second key below
    const [text] = [...shards.values()];
    expect(JSON.parse(text!).entries.old.value).toBe(2);

    // an old key that shares a shard with a new key is gone from the written text
    const keys = Array.from({ length: 500 }, (_, i) => `key${i}`);
    const a = keys[0]!;
    t = 0;
    cache.set(a, "x");
    const shardName = [...shards.entries()].find(([, v]) => v.includes(`"${a}"`))![0];
    const b = keys.find((k) => {
      const probe = memoryFiles();
      const c = createLastfmCache(probe.files, () => 0);
      c.set(a, 1);
      c.set(k, 1);
      return k !== a && probe.shards.size === 1;
    })!;
    t = KEPT_MS + 10;
    cache.set(b, "y");
    const written = shards.get(shardName)!;
    expect(written).not.toContain(`"${a}"`);
    expect(written).toContain(`"${b}"`);
  });

  it("reads a broken shard as empty and replaces it", () => {
    const { files, shards } = memoryFiles();
    const cache = createLastfmCache(files, () => 0);
    cache.set("k", 1);
    const name = [...shards.keys()][0]!;
    shards.set(name, "{");
    expect(cache.get("k")).toBeUndefined();
    cache.set("k", 2);
    expect(cache.get("k")).toEqual({ value: 2 });
    expect(() => JSON.parse(shards.get(name)!)).not.toThrow();
  });

  it("spreads keys over at most 64 files", () => {
    const { files, shards } = memoryFiles();
    const cache = createLastfmCache(files, () => 0);
    for (let i = 0; i < 1000; i++) cache.set(`key ${i}`, i);
    expect(shards.size).toBeLessThanOrEqual(SHARDS);
    expect(shards.size).toBeGreaterThan(32);
    for (const name of shards.keys()) expect(name).toMatch(/^[0-9a-f]{2}$/);
  });

  it("clear removes everything", () => {
    const m = memoryFiles();
    const cache = createLastfmCache(m.files, () => 0);
    cache.set("k", 1);
    cache.clear();
    expect(m.removed()).toBe(1);
    expect(cache.get("k")).toBeUndefined();
  });

  it("parses a shard once for many lookups while its file is unchanged", () => {
    const { files, reads } = memoryFiles();
    const cache = createLastfmCache(files, () => 0);
    for (let i = 0; i < 500; i++) cache.set(`key ${i}`, i);
    reads.length = 0;
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 500; i++) expect(cache.get(`key ${i}`)).toEqual({ value: i });
    }
    expect(reads.length).toBeLessThanOrEqual(SHARDS);
    expect(new Set(reads).size).toBe(reads.length);
  });

  it("reads a shard again once another process has written it", () => {
    const { files, shards } = memoryFiles();
    const mine = createLastfmCache(files, () => 0);
    const theirs = createLastfmCache(files, () => 0);
    mine.set("k", 1);
    expect(mine.get("k")).toEqual({ value: 1 });
    theirs.set("k", 2);
    expect(mine.get("k")).toEqual({ value: 2 });
    shards.clear();
    expect(mine.get("k")).toBeUndefined();
  });

  it("normalises keys", () => {
    expect(cacheKey("track.getsimilar", " Massive Attack ", "TEARDROP")).toBe(
      cacheKey("track.getsimilar", "massive attack", "teardrop"),
    );
    expect(cacheKey("a", "b")).toBe("a\u0000b");
  });

  it("does not treat inherited names as keys", () => {
    const { files } = memoryFiles();
    expect(createLastfmCache(files, () => 0).get("constructor")).toBeUndefined();
  });
});
