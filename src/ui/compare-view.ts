/**
 * Compare's page logic, without the DOM: which actions a side may have, the
 * groups each tab lists, swapping the sides, and the summary line.
 */

import { sortArtistRows, type ArtistRow, type ComparePlan, type VersionPair } from "../features/compare.js";

export type CompareTab = "summary" | "artists" | "songs" | "versions";

/** What the page knows of a side. */
export interface SideFacts {
  owned: boolean;
  favourites: boolean;
}

/** Whether songs may be added to or removed from a side: only an owned playlist. */
export function writable(side: SideFacts): boolean {
  return side.owned && !side.favourites;
}

/** The Artists tab's three lists; with `onlyOutOfStep`, "in both" keeps only those flagged. */
export function artistGroups(
  plan: ComparePlan,
  onlyOutOfStep: boolean,
): { onlyA: ArtistRow[]; onlyB: ArtistRow[]; both: ArtistRow[] } {
  return {
    onlyA: plan.artists.filter((r) => r.b === 0),
    onlyB: plan.artists.filter((r) => r.a === 0),
    both: plan.artists.filter((r) => r.a > 0 && r.b > 0 && (!onlyOutOfStep || r.outOfStep)),
  };
}

/** The Songs tab's three lists, as indexes into `plan.songs`. */
export function songGroups(plan: ComparePlan): { onlyA: number[]; onlyB: number[]; both: number[] } {
  const groups = { onlyA: [] as number[], onlyB: [] as number[], both: [] as number[] };
  plan.songs.forEach((song, i) => {
    (song.b.length === 0 ? groups.onlyA : song.a.length === 0 ? groups.onlyB : groups.both).push(i);
  });
  return groups;
}

/** The same comparison with A and B the other way round. */
export function swapped(plan: ComparePlan): ComparePlan {
  const { summary: s } = plan;
  const flip = (pair: VersionPair): VersionPair =>
    pair.kind === "quality"
      ? { ...pair, better: pair.better === "a" ? "b" : "a" }
      : { kind: "version", a: pair.b, b: pair.a };
  return {
    labels: [plan.labels[1], plan.labels[0]],
    sides: [plan.sides[1], plan.sides[0]],
    songs: plan.songs.map((song) => ({ ...song, a: song.b, b: song.a })),
    artists: sortArtistRows(
      plan.artists.map((row) => ({ ...row, a: row.b, b: row.a, songsA: row.songsB, songsB: row.songsA })),
    ),
    versions: plan.versions.map(flip),
    summary: {
      songsA: s.songsB,
      songsB: s.songsA,
      onlyA: s.onlyB,
      onlyB: s.onlyA,
      both: s.both,
      overlap: s.overlap,
      artistsA: s.artistsB,
      artistsB: s.artistsA,
      artistsBoth: s.artistsBoth,
      albumsA: s.albumsB,
      albumsB: s.albumsA,
      albumsBoth: s.albumsBoth,
    },
  };
}

/** "A: 12 songs · B: 8 songs · 6 in both (43%)", as the CLI's report begins. */
export function summaryLine(plan: ComparePlan): string {
  const [a, b] = plan.labels;
  const { songsA, songsB, both, overlap } = plan.summary;
  const songs = (n: number): string => `${n} song${n === 1 ? "" : "s"}`;
  return `${a}: ${songs(songsA)} · ${b}: ${songs(songsB)} · ${both} in both (${Math.round(overlap * 100)}%)`;
}
