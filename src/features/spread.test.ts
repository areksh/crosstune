import { describe, expect, it } from "vitest";
import { seededRandom, shuffle } from "./combine.js";
import { artistNameKey, keepApart } from "./spread.js";

const keys = (items: string[]) => keepApart(items, (item) => item[0]!); // "a1" -> artist "a"
const adjacent = (items: string[]) => items.filter((item, i) => i > 0 && items[i - 1]![0] === item[0]).length;

describe("keepApart", () => {
  it("keeps every item, once", () => {
    const input = ["a1", "a2", "b1", "a3", "c1", "b2"];
    expect([...keys(input)].sort()).toEqual([...input].sort());
  });
  it("leaves an order alone that already has no artist twice in a row", () => {
    expect(keys(["a1", "b1", "a2", "c1"])).toEqual(["a1", "b1", "a2", "c1"]);
  });
  it("moves as little as it can", () => {
    expect(keys(["a1", "a2", "b1", "c1"])).toEqual(["a1", "b1", "a2", "c1"]);
  });
  it("puts no artist twice in a row whenever no artist has more than half, rounded up", () => {
    const random = seededRandom(7);
    for (let round = 0; round < 200; round += 1) {
      const n = 2 + Math.floor(random() * 30);
      const most = Math.ceil(n / 2);
      const items: string[] = Array.from({ length: most }, (_, i) => `a${i}`);
      while (items.length < n) {
        items.push(`${"bcdef"[Math.floor(random() * 5)]}${items.length}`);
      }
      // artist b..f each stay at or under `most` because there are at most n - most of them
      expect(adjacent(keys(shuffle(items, random)))).toBe(0);
    }
  });
  it("keeps an artist with more than half down to the repeats that cannot be avoided", () => {
    // 5 of a, 2 others: a x a x a a a is the best there is -> 2 repeats
    expect(adjacent(keys(["a1", "a2", "a3", "a4", "a5", "b1", "c1"]))).toBe(2);
  });
  it("handles nothing and one", () => {
    expect(keys([])).toEqual([]);
    expect(keys(["a1"])).toEqual(["a1"]);
  });
});

describe("artistNameKey", () => {
  it("names an artist by the normalised name, and a song without one by itself", () => {
    expect(artistNameKey(" Björk ", "x")).toBe(artistNameKey("bjork", "y"));
    expect(artistNameKey(undefined, "x")).not.toBe(artistNameKey(undefined, "y"));
    expect(artistNameKey(undefined, "x")).not.toBe(artistNameKey("x", "z"));
  });
});

/** The first implementation of `keepApart`, kept as the yardstick for any faster one. */
function reference<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const left = items.map((item) => ({ item, key: keyOf(item) }));
  const counts = new Map<string, number>();
  left.forEach(({ key }) => counts.set(key, (counts.get(key) ?? 0) + 1));
  const out: T[] = [];
  let last: string | undefined;
  while (left.length > 0) {
    let pressing: string | undefined;
    for (const [key, count] of counts) {
      if (key !== last && count * 2 > left.length) {
        pressing = key;
      }
    }
    const index = left.findIndex(({ key }) => (pressing === undefined ? key !== last : key === pressing));
    const [next] = left.splice(Math.max(index, 0), 1);
    counts.set(next!.key, counts.get(next!.key)! - 1);
    last = next!.key;
    out.push(next!.item);
  }
  return out;
}

describe("keepApart against the reference", () => {
  it("gives the reference's order on 500 seeded random inputs of mixed shapes", () => {
    const random = seededRandom(2024);
    for (let round = 0; round < 500; round += 1) {
      const n = 1 + Math.floor(random() * 60);
      const kinds = 1 + Math.floor(random() * 8);
      const shape = round % 5;
      const items = Array.from({ length: n }, (_, i) => {
        let kind: number;
        if (shape === 0) kind = 0; // all one key
        else if (shape === 1) kind = i; // all distinct
        else if (shape === 2) kind = random() < 0.6 ? 0 : Math.floor(random() * kinds); // one key over half
        else kind = Math.floor(random() * kinds);
        return `k${kind}#${i}`;
      });
      const keyOf = (item: string) => item.split("#")[0]!;
      expect(keepApart(items, keyOf), items.join(",")).toEqual(reference(items, keyOf));
    }
  });
  it("handles 20,000 items over 10,000 artists quickly", () => {
    const items = Array.from({ length: 20_000 }, (_, i) => `k${i % 10_000}#${i}`);
    const started = performance.now();
    const out = keepApart(items, (item) => item.split("#")[0]!);
    expect(performance.now() - started).toBeLessThan(500);
    expect(out).toHaveLength(20_000);
  });
});
