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
