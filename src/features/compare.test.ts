import { describe, expect, it } from "vitest";

import type { Track } from "../services/model.js";
import { compareTracks, type CompareInput, type ComparePlan } from "./compare.js";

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

  it("joint artists count; guests only with includeGuests", () => {
    const song = track("Song (feat. Cee)", "Ay", { jointArtists: ["Bee"] });
    const without = compareTracks(side("A", song), side("B"));
    expect(without.artists.map((r) => r.name).sort()).toEqual(["Ay", "Bee"]);
    const withGuests = compareTracks(side("A", song), side("B"), { includeGuests: true });
    expect(withGuests.artists.map((r) => r.name).sort()).toEqual(["Ay", "Bee", "Cee"]);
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
