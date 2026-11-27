import { describe, expect, it } from "vitest";

import type { SongInfo, Version } from "./model.js";
import { diffVersions, formatDiff, type VersionDiff } from "./diff.js";

const v = (name: string, ids: string[], deleted?: true): Version => ({
  at: "2026-11-01T10:00:00.000Z",
  name,
  ids,
  ...(deleted ? { deleted } : {}),
});

describe("diffVersions", () => {
  it("counts copies, and reports added, removed and renamed", () => {
    const d = diffVersions(v("Mix", ["a", "a", "b"]), v("Mix 2", ["a", "b", "c"]), {});
    expect(d.removed).toEqual([{ id: "a", count: 1 }]);
    expect(d.added).toEqual([{ id: "c", count: 1 }]);
    expect(d.renamed).toEqual({ from: "Mix", to: "Mix 2" });
    expect(d.same).toBe(false);
  });

  it("a service swapping one id for another with the same ISRC is a swap, not a removal and an addition", () => {
    const songs: Record<string, SongInfo> = {
      old: { title: "Song", artist: "X", isrc: "gb-abc-12-00001" },
      new: { title: "Song", artist: "X", isrc: "GBABC1200001" },
      other: { title: "Other" },
    };
    const d = diffVersions(v("Mix", ["old", "other"]), v("Mix", ["new", "other", "new"]), songs);
    expect(d.swapped).toEqual([{ from: "old", to: "new", info: songs["new"] }]);
    expect(d.removed).toEqual([]);
    expect(d.added).toEqual([{ id: "new", info: songs["new"], count: 1 }]);
  });

  it("pairs swaps earliest removed with earliest added, one per pair", () => {
    const songs: Record<string, SongInfo> = {
      r1: { isrc: "AA1" },
      r2: { isrc: "AA1" },
      a1: { isrc: "AA1" },
    };
    const d = diffVersions(v("M", ["r1", "r2"]), v("M", ["a1"]), songs);
    expect(d.swapped).toHaveLength(1);
    expect(d.swapped[0]).toMatchObject({ from: "r1", to: "a1" });
    expect(d.removed).toEqual([{ id: "r2", info: songs["r2"], count: 1 }]);
    expect(d.added).toEqual([]);
  });

  it("moving one song is one move", () => {
    const d = diffVersions(v("M", ["a", "b", "c", "d", "e"]), v("M", ["b", "c", "d", "e", "a"]), {});
    expect(d.moved).toBe(1);
    expect(d.same).toBe(false);
    expect(d.added).toEqual([]);
  });

  it("moves with copies match copies in order", () => {
    expect(diffVersions(v("M", ["a", "b", "a"]), v("M", ["a", "b", "a"]), {}).moved).toBe(0);
    expect(diffVersions(v("M", ["a", "b", "a"]), v("M", ["b", "a", "a"]), {}).moved).toBe(1);
  });

  it("2,000 songs reversed is computed in under a second", () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `qobuz:${i}`);
    const start = Date.now();
    const d = diffVersions(v("M", ids), v("M", [...ids].reverse()), {});
    expect(Date.now() - start).toBeLessThan(1000);
    expect(d.moved).toBe(1999);
  });

  it("identical versions are the same", () => {
    const d = diffVersions(v("M", ["a", "b"]), v("M", ["a", "b"]), {});
    expect(d).toEqual({ added: [], removed: [], swapped: [], moved: 0, same: true });
  });

  it("works against a deleted version", () => {
    const gone = diffVersions(v("M", ["a", "b"]), v("M", [], true), {});
    expect(gone.removed.map((r) => r.id)).toEqual(["a", "b"]);
    const back = diffVersions(v("M", [], true), v("M", ["a"]), {});
    expect(back.added).toEqual([{ id: "a", count: 1 }]);
  });
});

describe("formatDiff", () => {
  const base: VersionDiff = { added: [], removed: [], swapped: [], moved: 0, same: false };
  it("says each kind of change in a line", () => {
    expect(formatDiff({ ...base, same: true })).toBe("Nothing changed.");
    expect(formatDiff({ ...base, renamed: { from: "A", to: "B" } })).toBe('Renamed from "A" to "B".');
    expect(
      formatDiff({
        ...base,
        added: [
          { id: "a", info: { title: "One", artist: "X" }, count: 1 },
          { id: "b", count: 1 },
          { id: "c", info: { title: "Three", artist: "Z" }, count: 1 },
          { id: "d", count: 1 },
        ],
      }),
    ).toBe("Added 4 songs: One - X, b, Three - Z, and 1 more.");
    expect(
      formatDiff({
        ...base,
        removed: [
          { id: "a", info: { title: "One", artist: "X" }, count: 1 },
          { id: "b", count: 1 },
        ],
      }),
    ).toBe("Removed 2 songs: One - X, b.");
    expect(formatDiff({ ...base, removed: [{ id: "a", count: 1 }] })).toBe("Removed 1 song: a.");
    expect(formatDiff({ ...base, swapped: [{ from: "a", to: "b" }] })).toBe(
      "1 song was swapped by the service for another copy of it.",
    );
    expect(formatDiff({ ...base, swapped: [{ from: "a", to: "b" }, { from: "c", to: "d" }] })).toBe(
      "2 songs were swapped by the service for other copies of them.",
    );
    expect(formatDiff({ ...base, moved: 2 })).toBe("2 songs moved.");
    expect(formatDiff({ ...base, moved: 1 })).toBe("1 song moved.");
    expect(formatDiff({ ...base, renamed: { from: "A", to: "B" }, moved: 2 })).toBe(
      'Renamed from "A" to "B".\n2 songs moved.',
    );
  });
});
