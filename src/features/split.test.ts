import { describe, expect, it, vi } from "vitest";

import type { Track } from "../services/model.js";
import {
  commitSplit,
  formatSplit,
  planSplit,
  resolveSplit,
  type SplitPlan,
  type SplitSourceClient,
} from "./split.js";

function t(id: number, extra: Partial<Track> = {}): Track {
  return { id, title: `T${id}`, ...extra } as unknown as Track;
}

function lib(label: string, ...tracks: Track[]) {
  return { label, tracks };
}

function parts(plan: SplitPlan): [string, number[]][] {
  return plan.parts.map((p) => [p.label, p.trackIds as unknown as number[]]);
}

describe("planSplit", () => {
  it("splits by decade, oldest first, unknown last, keeping the source's order within a part", () => {
    const plan = planSplit(
      lib(
        "Road Trip",
        t(1, { releaseDate: "1994-05-01" }),
        t(2, { releaseDate: "1971-01-01" }),
        t(3),
        t(4, { releaseDate: "1999-12-31" }),
        t(5, { releaseDate: "2003-01-01" }),
      ),
      { way: "decade" },
    );
    expect(parts(plan)).toEqual([
      ["1970s", [2]],
      ["1990s", [1, 4]],
      ["2000s", [5]],
      ["Unknown decade", [3]],
    ]);
    expect(plan.unknown).toBe(1);
    expect(plan.parts.map((p) => p.count)).toEqual([1, 2, 1, 1]);
  });

  it("names parts from the source's label, and from a template", () => {
    const tracks = [t(1, { releaseDate: "1994" }), t(2, { releaseDate: "1971" })];
    const plain = planSplit(lib("Road Trip", ...tracks), { way: "decade" });
    expect(plain.parts.map((p) => p.name)).toEqual(["Road Trip: 1970s", "Road Trip: 1990s"]);
    const custom = planSplit(lib("Road Trip", ...tracks), { way: "decade" }, "{n}. {part} ({name})");
    expect(custom.parts.map((p) => p.name)).toEqual([
      "1. 1970s (Road Trip)",
      "2. 1990s (Road Trip)",
    ]);
    expect(custom.source).toBe("Road Trip");
  });

  it.each([
    ["{name}", /needs \{part\} or \{n\}/],
    ["{name} {decade}", /unknown placeholder \{decade\}/i],
  ])("refuses the template %s", (template, message) => {
    expect(() => planSplit(lib("X", t(1, { releaseDate: "1990" })), { way: "decade" }, template)).toThrow(
      message,
    );
  });

  it("keeps a guard against two parts with the same name", () => {
    // Labels are unique within a plan and {part} or {n} is required, so a
    // template cannot collide; genres differing only in case are one part.
    const plan = planSplit(
      lib("X", t(1, { genre: "Jazz" }), t(2, { genre: " jazz " }), t(3, { genre: "Soul" })),
      { way: "genre" },
    );
    expect(plan.parts.map((p) => p.name)).toEqual(["X: Jazz", "X: Soul"]);
  });

  it("splits by genre, largest first, and says so when no song has one", () => {
    const plan = planSplit(
      lib("X", t(1), t(2, { genre: "Jazz" }), t(3, { genre: "Soul" }), t(4, { genre: "Jazz" }), t(5, { genre: "Jazz" })),
      { way: "genre" },
    );
    expect(plan.parts.map((p) => [p.label, p.count])).toEqual([
      ["Jazz", 3],
      ["Soul", 1],
      ["Unknown genre", 1],
    ]);
    expect(plan.unknown).toBe(1);
    const none = planSplit(lib("X", t(1), t(2)), { way: "genre" });
    expect(none.parts).toEqual([]);
    expect(none.note).toBe("None of these songs has a genre: only Qobuz gives one.");
  });

  it("splits by artist: the top N, then the rest", () => {
    const tracks = [
      t(1, { artist: "Air" }),
      t(2, { artist: "Bjork" }),
      t(3, { artist: "Air" }),
      t(4, { artist: "Björk" }),
      t(5, { artist: "Can" }),
      t(6, { artist: "Air" }),
      t(7),
    ];
    const plan = planSplit(lib("X", ...tracks), { way: "artist", top: 2, rest: true });
    expect(plan.parts.map((p) => [p.label, p.count])).toEqual([
      ["Air", 3],
      ["Bjork", 2],
      ["Other artists", 2],
    ]);
    expect(parts(plan)[2]).toEqual(["Other artists", [5, 7]]);
    const without = planSplit(lib("X", ...tracks), { way: "artist", top: 2, rest: false });
    expect(without.parts.map((p) => p.label)).toEqual(["Air", "Bjork"]);
    expect(without.leftOut).toBe(2);
    expect(plan.leftOut).toBe(0);
    expect(planSplit(lib("X", ...tracks), { way: "count", tracks: 3 }).leftOut).toBe(0);
    expect(planSplit(lib("X", t(1)), { way: "genre" }).leftOut).toBe(0);
  });

  it("splits by the year a song was added, falling back to when it was favourited", () => {
    const plan = planSplit(
      lib(
        "X",
        t(1, { addedAt: "2021-03-01T10:00:00Z" }),
        t(2, { favouritedAt: "2019-07-01T10:00:00Z" }),
        t(3, { addedAt: "2021-01-01", favouritedAt: "2015-01-01" }),
        t(4),
      ),
      { way: "year-added" },
    );
    expect(parts(plan)).toEqual([
      ["2019", [2]],
      ["2021", [1, 3]],
      ["Unknown year", [4]],
    ]);
    expect(plan.unknown).toBe(1);
    const none = planSplit(lib("X", t(1)), { way: "year-added" });
    expect(none.parts).toEqual([]);
    expect(none.note).toBe("These songs do not say when they were added.");
  });

  it("splits by quality from the bit depth and rate, leaving out empty classes", () => {
    const plan = planSplit(
      lib("X", t(1, { bitDepth: 16, samplingRate: 44.1 }), t(2, { bitDepth: 24, samplingRate: 96 }), t(3, { bitDepth: 24 })),
      { way: "quality" },
    );
    expect(parts(plan)).toEqual([
      ["Hi-res", [2, 3]],
      ["CD quality", [1]],
    ]);
    expect(plan.unknown).toBe(0);
  });

  it("splits by quality from the service's tier when that is all it says (TIDAL)", () => {
    const plan = planSplit(
      lib("X", t(1, { quality: "hires" }), t(2, { quality: "lossless" }), t(3, { quality: "lossy" }), t(4, { quality: "hires" })),
      { way: "quality" },
    );
    expect(parts(plan)).toEqual([
      ["Hi-res", [1, 4]],
      ["CD quality", [2]],
      ["Other quality", [3]],
    ]);
    expect(plan.unknown).toBe(0);
    expect(plan.note).toBeUndefined();
  });

  it("puts songs of unknown quality last, the bit depth and rate winning over the tier", () => {
    const plan = planSplit(
      lib(
        "X",
        t(1, { bitDepth: 24, samplingRate: 96 }),
        t(2, { quality: "lossless" }),
        t(3),
        t(4, { quality: "lossy" }),
        t(5, { bitDepth: 16, samplingRate: 44.1, quality: "hires" }),
        t(6, { hires: true }),
      ),
      { way: "quality" },
    );
    expect(parts(plan)).toEqual([
      ["Hi-res", [1, 6]],
      ["CD quality", [2, 5]],
      ["Other quality", [4]],
      ["Unknown quality", [3]],
    ]);
    expect(plan.unknown).toBe(1);
    expect(plan.parts.map((p) => p.key)).toEqual(["quality:hires", "quality:cd", "quality:other", "unknown"]);
  });

  it("makes nothing by quality when no song says what quality it is (Spotify)", () => {
    const plan = planSplit(lib("X", t(1), t(2), t(3)), { way: "quality" });
    expect(plan.parts).toEqual([]);
    expect(plan.unknown).toBe(0);
    expect(plan.note).toBe("None of these songs says what quality it is: not every service tells.");
  });

  it("cuts parts of at most N minutes, in order", () => {
    const plan = planSplit(
      lib("X", t(1, { duration: 200 }), t(2, { duration: 200 }), t(3, { duration: 200 }), t(4, { duration: 700 }), t(5, { duration: 100 })),
      { way: "length", minutes: 10 },
    );
    expect(parts(plan)).toEqual([
      ["Part 1", [1, 2, 3]],
      ["Part 2", [4]],
      ["Part 3", [5]],
    ]);
    expect(plan.parts.map((p) => p.seconds)).toEqual([600, 700, 100]);
  });

  it("counts an unknown length as four minutes", () => {
    const plan = planSplit(lib("X", t(1), t(2), t(3)), { way: "length", minutes: 8 });
    expect(parts(plan)).toEqual([
      ["Part 1", [1, 2]],
      ["Part 2", [3]],
    ]);
    expect(plan.parts.map((p) => p.seconds)).toEqual([480, 240]);
  });

  it("cuts parts of at most N songs", () => {
    const plan = planSplit(lib("X", t(1), t(2), t(3), t(4), t(5)), { way: "count", tracks: 2 });
    expect(plan.parts.map((p) => p.count)).toEqual([2, 2, 1]);
    expect(plan.parts.map((p) => p.name)).toEqual(["X: Part 1", "X: Part 2", "X: Part 3"]);
  });

  it("keeps repeats of a song as the source has them", () => {
    const plan = planSplit(
      lib("X", t(1, { releaseDate: "1990" }), t(2, { releaseDate: "1990" }), t(1, { releaseDate: "1990" })),
      { way: "decade" },
    );
    expect(parts(plan)).toEqual([["1990s", [1, 2, 1]]]);
  });

  it("notes when everything would go into one playlist", () => {
    const plan = planSplit(
      lib("X", t(1, { releaseDate: "1991" }), t(2, { releaseDate: "1995" })),
      { way: "decade" },
    );
    expect(plan.parts).toHaveLength(1);
    expect(plan.note).toBe("Everything would go into one playlist.");
  });

  it("refuses more than 50 parts, saying how many", () => {
    const tracks = Array.from({ length: 51 }, (_, i) => t(i + 1));
    expect(() => planSplit(lib("X", ...tracks), { way: "count", tracks: 1 })).toThrow(
      /That would make 51 playlists; the most at once is 50/,
    );
  });

  it("gives each part a stable key, unique within the plan", () => {
    const plan = planSplit(
      lib("X", t(1, { artist: "Air" }), t(2, { artist: "Can" }), t(3)),
      { way: "artist", top: 5, rest: true },
    );
    const keys = plan.parts.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(["artist:air", "artist:can", "rest"]);
  });

  const everyWay = [
    { way: "decade" },
    { way: "genre" },
    { way: "artist", top: 10, rest: true },
    { way: "artist", top: 1, rest: false },
    { way: "year-added" },
    { way: "quality" },
    { way: "length", minutes: 60 },
    { way: "count", tracks: 2 },
  ] as const;

  function song(id: number, extra: Partial<Track> = {}): Track {
    return t(id, {
      releaseDate: "1990-01-01",
      genre: "Jazz",
      artist: id % 2 === 0 ? "Air" : "Can",
      addedAt: "2020-01-01",
      bitDepth: 16,
      samplingRate: 44.1,
      duration: 200,
      ...extra,
    });
  }

  it.each(everyWay)("leaves local files out of a split %j, keeping episodes and videos", (by) => {
    const plan = planSplit(
      lib("X", song(1), song(2, { other: "local" }), song(3, { other: "episode" }), song(4), song(5, { other: "video" }), song(6, { other: "local" })),
      by,
    );
    const placed = plan.parts.flatMap((p) => p.trackIds as unknown as number[]);
    expect(placed).not.toContain(2);
    expect(placed).not.toContain(6);
    expect(placed).toContain(3);
    expect(placed).toContain(5);
    expect(plan.notCopied).toBe(2);
  });

  it("counts no local files where there are none, and no song left out for one", () => {
    expect(planSplit(lib("X", song(1), song(2)), { way: "decade" }).notCopied).toBe(0);
    const plan = planSplit(lib("X", song(1), song(2), song(4), song(3, { other: "local" })), { way: "artist", top: 1, rest: false });
    expect(plan.parts.map((p) => [p.label, p.count])).toEqual([["Air", 2]]);
    expect(plan.leftOut).toBe(1);
    expect(plan.notCopied).toBe(1);
  });

  it("gives no parts for a source of only local files", () => {
    const plan = planSplit(lib("X", song(1, { other: "local" }), song(2, { other: "local" })), { way: "decade" });
    expect(plan.parts).toEqual([]);
    expect(plan.notCopied).toBe(2);
  });

  it("does not expand a placeholder in the source's own name", () => {
    const plan = planSplit(lib("Mix {n} of {part}", t(1, { releaseDate: "1990" }), t(2, { releaseDate: "2001" })), {
      way: "decade",
    });
    expect(plan.parts.map((p) => p.name)).toEqual(["Mix {n} of {part}: 1990s", "Mix {n} of {part}: 2000s"]);
    const numbered = planSplit(lib("{name} {part}", t(1, { releaseDate: "1990" })), { way: "decade" }, "{n}. {name}");
    expect(numbered.parts.map((p) => p.name)).toEqual(["1. {name} {part}"]);
  });

  it("gives no parts for an empty source", () => {
    const plan = planSplit(lib("X"), { way: "decade" });
    expect(plan.parts).toEqual([]);
    expect(plan.note).toBeUndefined();
  });
});

describe("resolveSplit", () => {
  function client() {
    return {
      getFavoriteTracks: vi.fn(async () => [t(1, { releaseDate: "1990" }), t(2, { releaseDate: "2005" })]),
      getPlaylistTracks: vi.fn(async () => [t(3, { releaseDate: "1980" }), t(4, { releaseDate: "1985" })]),
      getUserPlaylists: vi.fn(async () => [{ id: 7, name: "Road Trip" }] as never),
      getPlaylist: vi.fn(async () => ({ id: 7, name: "Road Trip" }) as never),
    } satisfies SplitSourceClient;
  }

  it("reads a playlist and names the parts after it", async () => {
    const c = client();
    const plan = await resolveSplit(c, { type: "playlist", playlistId: 7 as never }, { way: "decade" });
    expect(c.getPlaylistTracks).toHaveBeenCalledWith(7);
    expect(plan.source).toBe("Road Trip");
    expect(plan.parts.map((p) => p.name)).toEqual(["Road Trip: 1980s"]);
  });

  it("names a playlist that is not in the library by asking for it", async () => {
    const c = { ...client(), getUserPlaylists: vi.fn(async () => [] as never), getPlaylist: vi.fn(async () => ({ id: 7, name: "Shared Mix" }) as never) };
    const plan = await resolveSplit(c, { type: "playlist", playlistId: "qobuz:7" as never }, { way: "decade" });
    expect(c.getPlaylist).toHaveBeenCalledWith("qobuz:7");
    expect(plan.source).toBe("Shared Mix");
    expect(plan.parts.map((p) => p.name)).toEqual(["Shared Mix: 1980s"]);
  });

  it("keeps the fallback name when asking for an unlisted playlist fails, and does not ask for a listed one", async () => {
    const c = {
      ...client(),
      getUserPlaylists: vi.fn(async () => [] as never),
      getPlaylist: vi.fn(async () => {
        throw new Error("not found");
      }),
    };
    const plan = await resolveSplit(c, { type: "playlist", playlistId: "qobuz:7" as never }, { way: "decade" });
    expect(plan.source).toBe("Playlist 7");
    const listed = client();
    await resolveSplit(listed, { type: "playlist", playlistId: 7 as never }, { way: "decade" });
    expect(listed.getPlaylist).not.toHaveBeenCalled();
  });

  it("reads the favourites", async () => {
    const plan = await resolveSplit(client(), { type: "favourites" }, { way: "decade" });
    expect(plan.source).toBe("Favourites");
    expect(plan.parts.map((p) => p.name)).toEqual(["Favourites: 1990s", "Favourites: 2000s"]);
  });
});

describe("commitSplit", () => {
  function writer() {
    let next = 0;
    return {
      createPlaylist: vi.fn(async (name: string) => ({ id: `p${++next}`, name })),
      addTracksToPlaylist: vi.fn(async () => undefined),
    };
  }
  const x = 1 as never;
  const y = 2 as never;

  it("creates each part in order, private unless asked", async () => {
    const w = writer();
    const result = await commitSplit(w as never, [
      { name: " One ", trackIds: [x, y] },
      { name: "Two", trackIds: [y] },
    ]);
    expect(w.createPlaylist.mock.calls).toEqual([
      ["One", { isPublic: false }],
      ["Two", { isPublic: false }],
    ]);
    expect(result).toEqual({
      made: [
        { name: "One", playlistId: "p1", count: 2 },
        { name: "Two", playlistId: "p2", count: 1 },
      ],
      failed: [],
    });
    const pub = writer();
    await commitSplit(pub as never, [{ name: "One", trackIds: [x] }], { isPublic: true });
    expect(pub.createPlaylist).toHaveBeenCalledWith("One", { isPublic: true });
  });

  it("goes on after a part fails, and reports it", async () => {
    const w = writer();
    w.createPlaylist.mockImplementation(async (name: string) => {
      if (name === "B") {
        throw new Error("name too long");
      }
      return { id: `id-${name}`, name };
    });
    const result = await commitSplit(w as never, [
      { name: "A", trackIds: [x] },
      { name: "B", trackIds: [x] },
      { name: "C", trackIds: [y] },
    ]);
    expect(result.made.map((m) => m.name)).toEqual(["A", "C"]);
    expect(result.failed).toEqual([{ name: "B", error: "name too long" }]);
  });

  it.each([
    [[{ name: "A", trackIds: [] }], /"A" has no songs/],
    [
      [
        { name: "A", trackIds: [x] },
        { name: " a ", trackIds: [y] },
      ],
      /two playlists called "A"/i,
    ],
  ])("refuses %j before making anything", async (choices, message) => {
    const w = writer();
    await expect(commitSplit(w as never, choices as never)).rejects.toThrow(message);
    expect(w.createPlaylist).not.toHaveBeenCalled();
  });

  it("refuses a song of another service before making anything", async () => {
    const w = { ...writer(), name: "qobuz" as const };
    const choices = [
      { name: "A", trackIds: ["qobuz:1"] },
      { name: "B", trackIds: ["qobuz:2"] },
      { name: "C", trackIds: ["tidal:3"] },
    ];
    await expect(commitSplit(w as never, choices as never)).rejects.toThrow("tidal:3 is not on Qobuz");
    expect(w.createPlaylist).not.toHaveBeenCalled();
  });

  it("names the playlist that was made but could not be filled", async () => {
    const w = writer();
    w.addTracksToPlaylist.mockImplementation(async (id: string) => {
      if (id === "p2") {
        throw new Error("add failed");
      }
    });
    const result = await commitSplit(w as never, [
      { name: "A", trackIds: [x] },
      { name: "B", trackIds: [x] },
      { name: "C", trackIds: [y] },
    ]);
    expect(result.made.map((m) => m.name)).toEqual(["A", "C"]);
    expect(result.failed).toEqual([{ name: "B", error: "add failed", playlistId: "p2" }]);
  });

  it("refuses more than 50 parts before making anything", async () => {
    const w = writer();
    const choices = Array.from({ length: 51 }, (_, i) => ({ name: `P${i}`, trackIds: [x] }));
    await expect(commitSplit(w as never, choices)).rejects.toThrow(/51 playlists; the most at once is 50/);
    expect(w.createPlaylist).not.toHaveBeenCalled();
  });
});

it("formatSplit lists the parts, the unknown count and the note", () => {
  const plan = planSplit(
    lib("X", t(1, { releaseDate: "1990", duration: 3700 }), t(2, { releaseDate: "1991", duration: 200 }), t(3)),
    { way: "decade" },
  );
  expect(formatSplit(plan)).toBe(
    [
      "  X: 1990s  2 songs, 1:05",
      "  X: Unknown decade  1 song, 0:04",
      "1 song has no decade and is in the last playlist.",
    ].join("\n"),
  );
  const two = planSplit(lib("X", t(1, { releaseDate: "1990" }), t(2), t(3)), { way: "decade" });
  expect(formatSplit(two)).toContain("2 songs have no decade and are in the last playlist.");
  const quality = planSplit(lib("X", t(1, { quality: "hires" }), t(2)), { way: "quality" });
  expect(formatSplit(quality)).toContain("1 song has no known quality and is in the last playlist.");
  const one = planSplit(lib("X", t(1, { releaseDate: "1990" })), { way: "decade" });
  const left = planSplit(lib("X", t(1, { artist: "Air" }), t(2, { artist: "Can" })), {
    way: "artist",
    top: 1,
    rest: false,
  });
  expect(formatSplit(left)).toContain("1 song by another artist, or none, is left out.");
  const lefts = planSplit(lib("X", t(1, { artist: "Air" }), t(2, { artist: "Can" }), t(3)), {
    way: "artist",
    top: 1,
    rest: false,
  });
  expect(formatSplit(lefts)).toContain("2 songs by other artists, or none, are left out.");
  expect(formatSplit(one)).toContain("Everything would go into one playlist.");
});

it("formatSplit counts the local files left out", () => {
  const one = planSplit(lib("X", t(1, { releaseDate: "1990" }), t(2, { other: "local" })), { way: "decade" });
  expect(formatSplit(one).split("\n")).toContain("1 local file is left out: it cannot be added to a playlist.");
  const two = planSplit(lib("X", t(1, { other: "local" }), t(2, { other: "local" })), { way: "decade" });
  expect(formatSplit(two)).toBe("2 local files are left out: they cannot be added to a playlist.");
  expect(formatSplit(planSplit(lib("X", t(1, { releaseDate: "1990" })), { way: "decade" }))).not.toContain("local");
});
