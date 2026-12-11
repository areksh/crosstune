import { describe, expect, it, vi } from "vitest";

import type { Playlist, Track } from "../services/model.js";
import {
  CompareReadError,
  compareTracks,
  copiesFor,
  formatCompare,
  makeLike,
  removalOf,
  resolveCompare,
  sidesProblem,
  songsOfArtists,
  type CompareClient,
  type CompareInput,
  type ComparePlan,
  type CompareSide,
} from "./compare.js";

let next = 1;
function track(title: string, artist: string | undefined, extra: Partial<Track> = {}): Track {
  const id = next++;
  return { id, title, ...(artist !== undefined && { artist }), playlistTrackId: `e${id}`, ...extra } as Track;
}

function side(label: string, ...tracks: Track[]): CompareInput {
  return { label, side: { type: "playlist", playlistId: label }, tracks } as CompareInput;
}

/** `n` distinct songs by one artist. */
function songsBy(artist: string, n: number, extra: Partial<Track> = {}): Track[] {
  return Array.from({ length: n }, (_, i) => track(`${artist} song ${i + 1}`, artist, extra));
}

function row(plan: ComparePlan, name: string) {
  return plan.artists.find((r) => r.name === name);
}

describe("compareTracks: songs", () => {
  it("splits songs into only A, only B and both", () => {
    const x = track("X", "P");
    const y = track("Y", "P", { isrc: "GBAAA0000001" });
    const y2 = track("Y (2011)", "P", { isrc: "GBAAA0000001" });
    const z = track("Z", "Q");
    const plan = compareTracks(side("A", x, y), side("B", y2, z));
    expect(plan.summary).toMatchObject({ songsA: 2, songsB: 2, onlyA: 1, onlyB: 1, both: 1 });
    expect(plan.summary.overlap).toBeCloseTo(1 / 3);
    const both = plan.songs.filter((s) => s.a.length > 0 && s.b.length > 0);
    expect(both).toHaveLength(1);
    expect(both[0]!.a).toHaveLength(1);
    expect(both[0]!.b).toHaveLength(1);
  });

  it("counts a duplicated song once", () => {
    const x = track("X", "P");
    const again = { ...x, playlistTrackId: "e-again" } as Track;
    const plan = compareTracks(side("A", x, again), side("B"));
    expect(plan.summary.songsA).toBe(1);
    expect(plan.songs[0]!.a).toHaveLength(2);
    expect(row(plan, "P")!.a).toBe(1);
  });

  it("songs without an artist are in Songs, not Artists", () => {
    const local = track("Voice memo", undefined);
    const blank = track("Voice memo", "  ");
    const plan = compareTracks(side("A", local), side("B", blank));
    expect(plan.artists).toEqual([]);
    expect(plan.summary).toMatchObject({ onlyA: 1, onlyB: 1, both: 0 });
  });

  it("an empty side", () => {
    const plan = compareTracks(side("A"), side("B", ...songsBy("P", 3)));
    expect(plan.summary).toMatchObject({ songsA: 0, songsB: 3, onlyB: 3, both: 0, overlap: 0 });
    expect(plan.artists.every((r) => !r.outOfStep)).toBe(true);
    expect(compareTracks(side("A"), side("B")).summary.overlap).toBe(0);
  });
});

describe("compareTracks: artists", () => {
  it("matches main artists by id within a service", () => {
    const one = track("Song A", "Nova", { artistId: "qobuz:1" } as Partial<Track>);
    const two = track("Song B", "Nova", { artistId: "qobuz:2" } as Partial<Track>);
    const plan = compareTracks(side("A", one), side("B", two));
    const novas = plan.artists.filter((r) => r.name === "Nova");
    expect(novas).toHaveLength(2);
    expect(novas.map((r) => [r.a, r.b])).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  it("matches by name when either side has no id", () => {
    const a = track("Joga", "Björk", { artistId: "qobuz:1" } as Partial<Track>);
    const b = track("Hyperballad", "bjork");
    const plan = compareTracks(side("A", a), side("B", b));
    expect(plan.artists).toHaveLength(1);
    expect(plan.artists[0]).toMatchObject({ name: "Björk", a: 1, b: 1 });
  });

  it("within one service, one id is one artist however it is spelled", () => {
    const a = track("Purple Rain", "Prince", { artistId: "qobuz:7" } as Partial<Track>);
    const b = track("Gett Off", "The Artist", { artistId: "qobuz:7" } as Partial<Track>);
    const plan = compareTracks(
      { label: "A", side: { type: "playlist", playlistId: "qobuz:100" }, tracks: [a] } as CompareInput,
      { label: "B", side: { type: "playlist", playlistId: "qobuz:200" }, tracks: [b] } as CompareInput,
    );
    expect(plan.artists).toHaveLength(1);
    expect(plan.artists[0]).toMatchObject({ key: "i:qobuz:7", a: 1, b: 1 });
  });

  it("across services, artists match by name", () => {
    const a = track("Song A", "Nova", { artistId: "qobuz:1" } as Partial<Track>);
    const b = track("Song B", "Nova", { artistId: "tidal:9" } as Partial<Track>);
    const plan = compareTracks(
      { label: "A", side: { type: "playlist", playlistId: "qobuz:100" }, tracks: [a] } as CompareInput,
      { label: "B", side: { type: "playlist", playlistId: "tidal:200" }, tracks: [b] } as CompareInput,
    );
    expect(plan.artists).toHaveLength(1);
    expect(plan.artists[0]).toMatchObject({ name: "Nova", a: 1, b: 1 });
  });

  it("counts main artists only; joint and guest credits with includeCredits", () => {
    const song = track("Song (feat. Cee)", "Ay", { jointArtists: ["Bee"] });
    const without = compareTracks(side("A", song), side("B"));
    expect(without.artists.map((r) => r.name)).toEqual(["Ay"]);
    const withCredits = compareTracks(side("A", song), side("B"), { includeCredits: true });
    expect(withCredits.artists.map((r) => r.name).sort()).toEqual(["Ay", "Bee", "Cee"]);
  });

  it("a co-credit on a song both have is not an artist only in one", () => {
    const shared = track("Spacegrass", "Clutch", { isrc: "USAAA0000001", jointArtists: ["Greg Calbi"] });
    const bare = track("Spacegrass", "Clutch", { isrc: "USAAA0000001" });
    const plan = compareTracks(side("A", shared), side("B", bare));
    expect(plan.artists.map((r) => [r.name, r.a, r.b])).toEqual([["Clutch", 1, 1]]);
  });

  it("orders rows: only A, only B, then both, each by count then name", () => {
    const plan = compareTracks(
      side("A", ...songsBy("Ann", 1), ...songsBy("Abe", 2), ...songsBy("Both", 1)),
      side("B", ...songsBy("Bob", 1), ...songsBy("Both", 1)),
    );
    expect(plan.artists.map((r) => r.name)).toEqual(["Abe", "Ann", "Bob", "Both"]);
  });

  it("gives each row the songs it is on, per side", () => {
    const plan = compareTracks(side("A", ...songsBy("P", 2)), side("B", ...songsBy("P", 1)));
    const p = row(plan, "P")!;
    expect(p.songsA).toHaveLength(2);
    expect(p.songsB).toHaveLength(1);
    for (const i of p.songsA) {
      expect(plan.songs[i]!.a.length).toBeGreaterThan(0);
    }
  });

  it("flags out of step", () => {
    const plan = compareTracks(
      side("A", ...songsBy("P", 10), ...songsBy("Q", 10), ...songsBy("R", 10), ...songsBy("S", 4)),
      side("B", ...songsBy("P", 3), ...songsBy("Q", 3), ...songsBy("R", 1), ...songsBy("S", 3)),
    );
    expect(plan.artists.filter((r) => r.outOfStep).map((r) => r.name).sort()).toEqual(["R", "S"]);
  });

  it("flags nothing with fewer than 3 shared artists", () => {
    const plan = compareTracks(
      side("A", ...songsBy("P", 10), ...songsBy("R", 10)),
      side("B", ...songsBy("P", 3), ...songsBy("R", 1)),
    );
    expect(plan.artists.some((r) => r.outOfStep)).toBe(false);
  });
});

describe("compareTracks: albums", () => {
  it("counts albums by albumId within a service, by artist + album title across", () => {
    const a1 = track("One", "P", { album: "Debut", albumId: "qobuz:a1" } as Partial<Track>);
    const a2 = track("Two", "P", { album: "Second", albumId: "qobuz:a2" } as Partial<Track>);
    const b1 = track("Three", "P", { album: "Debut", albumId: "qobuz:a1" } as Partial<Track>);
    const b2 = track("Four", "P", { album: "second" });
    const plan = compareTracks(side("A", a1, a2), side("B", b1, b2));
    expect(plan.summary).toMatchObject({ albumsA: 2, albumsB: 2, albumsBoth: 2 });
  });
});

describe("compareTracks: versions", () => {
  it("pairs copies in both that differ in quality", () => {
    const cd = track("Song", "X", { isrc: "GBAAA0000009", bitDepth: 16, samplingRate: 44.1 });
    const hires = track("Song", "X", { isrc: "GBAAA0000009", bitDepth: 24, samplingRate: 96 });
    const plan = compareTracks(side("A", cd), side("B", hires));
    expect(plan.versions).toEqual([{ kind: "quality", song: 0, better: "b" }]);
  });

  it("does not pair copies of equal or unknown quality", () => {
    const one = track("Song", "X", { isrc: "GBAAA0000010", bitDepth: 16, samplingRate: 44.1 });
    const same = track("Song", "X", { isrc: "GBAAA0000010", bitDepth: 16, samplingRate: 44.1 });
    const unknown = track("Song", "X", { isrc: "GBAAA0000010" });
    expect(compareTracks(side("A", one), side("B", same)).versions).toEqual([]);
    expect(compareTracks(side("A", one), side("B", unknown)).versions).toEqual([]);
  });

  it("pairs other versions across the sides", () => {
    const studio = track("Song", "X", { isrc: "GBAAA0000011" });
    const live = track("Song", "X", { isrc: "GBAAA0000012", version: "Live" });
    const plan = compareTracks(side("A", studio), side("B", live));
    expect(plan.summary).toMatchObject({ onlyA: 1, onlyB: 1, both: 0 });
    expect(plan.versions).toEqual([{ kind: "version", a: 0, b: 1 }]);
  });
});

describe("sidesProblem", () => {
  it("refuses the same playlist twice", () => {
    const p = { type: "playlist", playlistId: "qobuz:1" } as CompareSide;
    expect(sidesProblem(p, { ...p })).toMatch(/same playlist/);
  });

  it("refuses two favourites", () => {
    expect(sidesProblem({ type: "favourites" }, { type: "favourites" })).toMatch(/favourites/i);
  });

  it("accepts a playlist and the favourites", () => {
    expect(sidesProblem({ type: "playlist", playlistId: "qobuz:1" } as CompareSide, { type: "favourites" })).toBeUndefined();
  });
});

describe("resolveCompare", () => {
  const mix = { type: "playlist", playlistId: "qobuz:1" } as CompareSide;
  const other = { type: "playlist", playlistId: "tidal:2" } as CompareSide;

  function client(fail?: string): CompareClient {
    return {
      getFavoriteTracks: vi.fn(async () => [track("Fav", "F")]),
      getPlaylistTracks: vi.fn(async (id) => {
        if (id === fail) {
          throw new Error("Not found");
        }
        return [track(`Song of ${String(id)}`, "P")];
      }),
      getUserPlaylists: vi.fn(async () => [
        { id: "qobuz:1", name: "Mix" },
        { id: "tidal:2", name: "Mix" },
      ] as Playlist[]),
    };
  }

  it("labels each side, with the service when they differ", async () => {
    const plan = await resolveCompare(client(), mix, other);
    expect(plan.labels).toEqual(["Mix on Qobuz", "Mix on TIDAL"]);
    expect(plan.summary).toMatchObject({ songsA: 1, songsB: 1 });
  });

  it("labels the favourites", async () => {
    const plan = await resolveCompare(client(), mix, { type: "favourites" });
    expect(plan.labels).toEqual(["Mix", "Favourites"]);
  });

  it("names the side it could not read", async () => {
    const failing = resolveCompare(client("tidal:2"), mix, other);
    await expect(failing).rejects.toBeInstanceOf(CompareReadError);
    await expect(failing).rejects.toMatchObject({ side: "b", label: "Mix on TIDAL" });
    const error = await failing.catch((e: unknown) => e as CompareReadError);
    expect((error.cause as Error).message).toBe("Not found");
  });

  it("refuses sides it cannot compare", async () => {
    await expect(resolveCompare(client(), mix, mix)).rejects.toThrow(/same playlist/);
  });
});

describe("actions", () => {
  const x = track("X", "P");
  const x2 = { ...x, playlistTrackId: "e-x2" } as Track;
  const y = track("Y", "P");
  const z = track("Z", "Q");
  const plan = compareTracks(side("A", x, x2, y), side("B", y, z));
  const index = (t: Track) => plan.songs.findIndex((s) => [...s.a, ...s.b].some((c) => c.id === t.id));

  it("removes every copy", () => {
    expect(removalOf(plan, "a", [index(x)])).toEqual({
      playlistId: "A",
      entries: [x.playlistTrackId, "e-x2"],
    });
  });

  it("refuses to remove from favourites", () => {
    const fav = compareTracks(side("A", x), { label: "Favourites", side: { type: "favourites" }, tracks: [z] });
    expect(() => removalOf(fav, "b", [1])).toThrow(/favourites/i);
  });

  it("finds an artist's songs on one side", () => {
    expect(songsOfArtists(plan, "a", ["n:p"])).toEqual([index(x), index(y)]);
    expect(songsOfArtists(plan, "b", ["n:p", "n:q"])).toEqual([index(y), index(z)]);
  });

  it("copies only what the other side lacks", () => {
    expect(copiesFor(plan, "b", [index(x), index(y)]).map((t) => t.id)).toEqual([x.id]);
  });

  it("make like: adds what is missing and removes what the other lacks", () => {
    const like = makeLike(plan, "b");
    expect(like.add.map((t) => t.id)).toEqual([x.id]);
    expect(like.remove).toEqual({ playlistId: "B", entries: [z.playlistTrackId] });
  });

  it("formats a report", () => {
    const text = formatCompare(plan);
    expect(text.split("\n")[0]).toBe("A: 2 songs · B: 2 songs · 1 in both (33%)");
    for (const heading of ["Artists only in B", "Songs only in A", "Songs only in B"]) {
      expect(text).toContain(heading);
    }
    expect(text).toContain("Q");
  });
});

describe("episodes and local files", () => {
  it("are not artists, and match only by id or ISRC", () => {
    const local = track("Roads", "Portishead", { other: "local" } as Partial<Track>);
    const streamed = track("Roads", "Portishead");
    const plan = compareTracks(side("A", local), side("B", streamed));
    expect(plan.summary).toMatchObject({ onlyA: 1, onlyB: 1, both: 0 });
    expect(plan.artists.map((r) => [r.name, r.a, r.b])).toEqual([["Portishead", 0, 1]]);
  });

  it("are never copied across nor removed", () => {
    const episode = track("Episode 1", "A Show", { other: "episode" } as Partial<Track>);
    const song = track("Song", "P");
    const plan = compareTracks(side("A", episode, song), side("B"));
    expect(copiesFor(plan, "b", [0, 1]).map((t) => t.title)).toEqual(["Song"]);
    expect(removalOf(plan, "a", [0, 1]).entries).toEqual([song.playlistTrackId]);
    expect(makeLike(plan, "b").add.map((t) => t.title)).toEqual(["Song"]);
  });
});

describe("formatCompare: versions", () => {
  it("lists songs held in another version or quality", () => {
    const studio = track("Song", "X", { isrc: "GBAAA0000021" });
    const live = track("Song", "X", { isrc: "GBAAA0000022", version: "Live" });
    const text = formatCompare(compareTracks(side("A", studio), side("B", live)));
    expect(text).toContain("Other versions (1):");
    expect(text).toContain("X - Song: original in A, Live in B");
  });
});
