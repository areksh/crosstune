import { describe, expect, it } from "vitest";

import { pruneCache } from "./cache-prune.js";

describe("pruneCache", () => {
  it("takes the least recently used first, until it fits", () => {
    const files = [
      { path: "new", size: 40, usedAt: 300 },
      { path: "old", size: 40, usedAt: 100 },
      { path: "mid", size: 40, usedAt: 200 },
    ];
    expect(pruneCache(files, 50)).toEqual(["old", "mid"]);
    expect(pruneCache(files, 80)).toEqual(["old"]);
    expect(pruneCache(files, 120)).toEqual([]);
  });
});
