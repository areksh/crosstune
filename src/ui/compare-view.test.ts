import { describe, expect, it } from "vitest";

import { compareTracks, type CompareInput } from "../features/compare.js";
import type { Track } from "../services/model.js";
import { artistGroups, reviewLines, songGroups, summaryLine, swapped, TickMemory, writable } from "./compare-view.js";

let next = 1;
const track = (title: string, artist: string): Track =>
  ({ id: next, title, artist, playlistTrackId: `e${next++}` }) as Track;
const songs = (artist: string, n: number) => Array.from({ length: n }, (_, i) => track(`${artist} ${i}`, artist));
const side = (label: string, tracks: Track[]): CompareInput =>
  ({ label, side: { type: "playlist", playlistId: label }, tracks }) as CompareInput;

const plan = compareTracks(
  side("A", [...songs("P", 10), ...songs("Q", 10), ...songs("R", 10), ...songs("S", 4), ...songs("OnlyA", 2)]),
  side("B", [...songs("P", 3), ...songs("Q", 3), ...songs("R", 1), ...songs("S", 3), ...songs("OnlyB", 1)]),
);

describe("writable", () => {
  it("needs a playlist of your own", () => {
    expect(writable({ owned: true, favourites: false })).toBe(true);
    expect(writable({ owned: false, favourites: false })).toBe(false);
    expect(writable({ owned: true, favourites: true })).toBe(false);
  });
});

describe("artistGroups", () => {
  it("splits the rows into only A, only B and both", () => {
    const groups = artistGroups(plan, false);
    expect(groups.onlyA.map((r) => r.name)).toEqual(["OnlyA"]);
    expect(groups.onlyB.map((r) => r.name)).toEqual(["OnlyB"]);
    expect(groups.both.map((r) => r.name)).toEqual(["P", "Q", "R", "S"]);
  });

  it("keeps only those out of step in both, when asked", () => {
    const groups = artistGroups(plan, true);
    expect(groups.both.map((r) => r.name)).toEqual(["R", "S"]);
    expect(groups.onlyA).toHaveLength(1);
  });
});

describe("songGroups", () => {
  it("lists song indexes per group", () => {
    const groups = songGroups(plan);
    // "P 0".."P 2" and the like are the same songs on both sides.
    expect(groups.onlyA).toHaveLength(26);
    expect(groups.onlyB).toHaveLength(1);
    expect(groups.both).toHaveLength(10);
    expect([...groups.onlyA, ...groups.onlyB, ...groups.both].sort((x, y) => x - y)).toEqual(plan.songs.map((_, i) => i));
  });
});

describe("swapped", () => {
  it("swaps the sides everywhere", () => {
    const s = swapped(plan);
    expect(s.labels).toEqual(["B", "A"]);
    expect(s.summary.songsA).toBe(plan.summary.songsB);
    expect(s.summary.onlyA).toBe(plan.summary.onlyB);
    expect(artistGroups(s, false).onlyA.map((r) => r.name)).toEqual(["OnlyB"]);
    const r = s.artists.find((row) => row.name === "R")!;
    expect([r.a, r.b]).toEqual([1, 10]);
    expect(s.songs[r.songsA[0]!]!.a).toHaveLength(1);
  });

  it("swapped twice is the same", () => {
    expect(swapped(swapped(plan))).toEqual(plan);
  });
});

describe("summaryLine", () => {
  it("says the counts and the overlap", () => {
    expect(summaryLine(plan)).toBe("A: 36 songs · B: 11 songs · 10 in both (27%)");
  });
});

describe("TickMemory", () => {
  it("keeps what was unticked while the plan stays", () => {
    const ticks = new TickMemory();
    ticks.forPlan(plan);
    expect(ticks.ticked("only-a", "n:onlya", true)).toBe(true);
    ticks.set("only-a", "n:onlya", false);
    ticks.forPlan(plan);
    expect(ticks.ticked("only-a", "n:onlya", true)).toBe(false);
    expect(ticks.ticked("both", "n:p", false)).toBe(false);
    ticks.set("both", "n:p", true);
    expect(ticks.ticked("both", "n:p", false)).toBe(true);
  });

  it("starts again for another plan", () => {
    const ticks = new TickMemory();
    ticks.forPlan(plan);
    ticks.set("only-a", "n:onlya", false);
    ticks.forPlan(swapped(plan));
    expect(ticks.ticked("only-a", "n:onlya", true)).toBe(true);
  });
});

describe("reviewLines", () => {
  it("lists every song to add and to remove", () => {
    const groups = songGroups(plan);
    const lines = reviewLines(plan, { add: [plan.songs[groups.onlyB[0]!]!.b[0]!], remove: { from: "a", songs: groups.onlyA.slice(0, 2) } });
    expect(lines.adds).toEqual(["OnlyB - OnlyB 0"]);
    expect(lines.removes).toHaveLength(2);
    expect(lines.removes[0]).toMatch(/^[A-Za-z]+ - /);
  });
});
