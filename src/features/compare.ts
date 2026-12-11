/**
 * Compare two playlists (or a playlist and the favourites): which songs,
 * artists and albums each has that the other lacks, which both have, and
 * where both hold a song in another version or quality.
 *
 * Songs are matched as Combine matches them ({@link groupCopies}): the same
 * track id, else the deduplicator's ISRC or normalised artist + title. A song
 * counts once on a side however many copies it has there, and every copy is
 * kept so a removal takes them all.
 *
 * Artists are who a song is by as Remove artists sees it (`artist-match.ts`):
 * its main artist, its joint artists, and with `includeGuests` its guests.
 * Within a service, a main artist is told apart by id when two artists share
 * a name; otherwise, and across services, artists match by normalised name.
 *
 * As with every tool this is split into resolve (reading both sides into a
 * {@link ComparePlan}) and the writes, which reuse the existing write paths;
 * {@link compareTracks} is the pure core.
 */

import { parseId, type PlaylistId } from "../services/ids.js";
import type { Track } from "../services/model.js";
import { guestNamesOf } from "./artist-match.js";
import { groupCopies } from "./combine.js";
import { normalise } from "./deduplicate.js";
import { normaliseArtistName } from "./track-filter.js";

/** One side of a comparison: the favourites or one playlist. */
export type CompareSide = { type: "favourites" } | { type: "playlist"; playlistId: PlaylistId };

/** A side's tracks, with the name it is shown under. */
export interface CompareInput {
  label: string;
  side: CompareSide;
  tracks: readonly Track[];
}

export interface CompareOptions {
  /** Count a song for its guests too (credited, or "feat." in the title). Default off. */
  includeGuests?: boolean;
}

/** One song: every copy of it on each side, in playlist order. */
export interface ComparedSong {
  a: Track[];
  b: Track[];
  title: string;
  artist?: string;
}

/** An artist and how many of the compared songs each side has by them. */
export interface ArtistRow {
  /** `i:<artist id>` where the id tells two artists of one name apart, else `n:<normalised name>`. */
  key: string;
  /** As the first song by them spells it. */
  name: string;
  /** Distinct songs on each side. */
  a: number;
  b: number;
  /** Their songs on each side: indexes into {@link ComparePlan.songs}. */
  songsA: number[];
  songsB: number[];
  /** In both, with a share far from the two playlists' typical one. */
  outOfStep: boolean;
}

/** A song held differently on the two sides. */
export type VersionPair =
  /** Both have the song, one in better quality. */
  | { kind: "quality"; song: number; better: "a" | "b" }
  /** A song only in A and one only in B: the same artist and title, another version. */
  | { kind: "version"; a: number; b: number };

export interface CompareSummary {
  songsA: number;
  songsB: number;
  onlyA: number;
  onlyB: number;
  both: number;
  /** Songs in both, of the songs in either: 0..1, 0 when both are empty. */
  overlap: number;
  artistsA: number;
  artistsB: number;
  artistsBoth: number;
  albumsA: number;
  albumsB: number;
  albumsBoth: number;
}

/** The reviewable outcome of a comparison. */
export interface ComparePlan {
  labels: [string, string];
  sides: [CompareSide, CompareSide];
  /** Every song, in first-seen order (A's, then those only B has). */
  songs: ComparedSong[];
  /** Only in A, only in B, then in both; each by song count, then name. */
  artists: ArtistRow[];
  versions: VersionPair[];
  summary: CompareSummary;
}

/** How far from the typical share an artist's is before it is flagged: twice either way. */
const OUT_OF_STEP = Math.log(2);
/** The fewest artists in both for a typical share to mean anything. */
const OUT_OF_STEP_MIN = 3;

interface Copy {
  track: Track;
  side: 0 | 1;
  position: number;
  /** The track as the song matcher sees it (see {@link matchable}). */
  matched: Track;
}

/** Compare two sides' tracks (the pure core of the tool). */
export function compareTracks(a: CompareInput, b: CompareInput, options: CompareOptions = {}): ComparePlan {
  const copies: Copy[] = [
    ...a.tracks.map((track, position) => ({ track, side: 0 as const, position, matched: matchable(track) })),
    ...b.tracks.map((track, position) => ({ track, side: 1 as const, position, matched: matchable(track) })),
  ];
  const groups = groupCopies(
    copies.map((copy) => ({ copy, track: copy.matched })),
    true,
  ).map((group) => group.map(({ copy }) => copy)).map((group) =>
    [...group].sort((x, y) => x.side - y.side || x.position - y.position),
  );
  groups.sort((x, y) => x[0]!.side - y[0]!.side || x[0]!.position - y[0]!.position);
  const songs: ComparedSong[] = groups.map((group) => {
    const first = group[0]!.track;
    return {
      a: group.filter((c) => c.side === 0).map((c) => c.track),
      b: group.filter((c) => c.side === 1).map((c) => c.track),
      title: first.title,
      ...(hasArtist(first) && { artist: first.artist }),
    };
  });

  const artists = artistRows(songs, options.includeGuests ?? false);
  const albums = albumCounts(songs);
  const onlyA = songs.filter((s) => s.b.length === 0).length;
  const onlyB = songs.filter((s) => s.a.length === 0).length;
  const both = songs.length - onlyA - onlyB;
  return {
    labels: [a.label, b.label],
    sides: [a.side, b.side],
    songs,
    artists,
    versions: [],
    summary: {
      songsA: onlyA + both,
      songsB: onlyB + both,
      onlyA,
      onlyB,
      both,
      overlap: songs.length === 0 ? 0 : both / songs.length,
      artistsA: artists.filter((r) => r.a > 0).length,
      artistsB: artists.filter((r) => r.b > 0).length,
      artistsBoth: artists.filter((r) => r.a > 0 && r.b > 0).length,
      ...albums,
    },
  };
}

/**
 * A track without an artist (a local file, an episode) as the matcher sees it:
 * a name no other track has, so only its id or ISRC can match it -- two voice
 * memos of one title are not one song.
 */
function matchable(track: Track): Track {
  return hasArtist(track) ? track : { ...track, artist: `\u0000${String(track.id)}` };
}

function hasArtist(track: Track): track is Track & { artist: string } {
  return track.artist !== undefined && track.artist.trim().length > 0;
}

/**
 * Keys names, telling apart by id only the names that need it: a name for
 * which one service has two or more ids is two artists (or albums), and each
 * is keyed by its id; any other name is keyed by itself, so it matches across
 * services and between copies with and without an id.
 */
class Keyer {
  readonly #ids = new Map<string, Map<string, Set<string>>>();

  see(name: string, id: unknown): void {
    if (id === undefined) {
      return;
    }
    const service = (typeof id === "string" ? parseId(id)?.service : undefined) ?? "";
    const byService = this.#ids.get(name) ?? new Map<string, Set<string>>();
    this.#ids.set(name, byService);
    const ids = byService.get(service) ?? new Set<string>();
    byService.set(service, ids);
    ids.add(String(id));
  }

  key(name: string, id: unknown): string {
    const ambiguous = [...(this.#ids.get(name)?.values() ?? [])].some((ids) => ids.size > 1);
    return ambiguous && id !== undefined ? `i:${String(id)}` : `n:${name}`;
  }
}

/** Who a track is by, as `[normalised name, id?, spelling]`. */
function creditsOf(track: Track, includeGuests: boolean): Array<[string, unknown, string]> {
  const credits: Array<[string, unknown, string]> = [];
  if (hasArtist(track)) {
    credits.push([normaliseArtistName(track.artist), track.artistId, track.artist]);
  }
  const others = [...(track.jointArtists ?? []), ...(includeGuests ? guestNamesOf(track) : [])];
  for (const name of others) {
    if (name.trim().length > 0) {
      credits.push([normaliseArtistName(name), undefined, name.trim()]);
    }
  }
  return credits;
}

function artistRows(songs: readonly ComparedSong[], includeGuests: boolean): ArtistRow[] {
  const keyer = new Keyer();
  const sides = (song: ComparedSong): Array<[0 | 1, Track]> => [
    ...(song.a[0] === undefined ? [] : [[0, song.a[0]] as [0, Track]]),
    ...(song.b[0] === undefined ? [] : [[1, song.b[0]] as [1, Track]]),
  ];
  for (const song of songs) {
    for (const [, track] of sides(song)) {
      for (const [name, id] of creditsOf(track, includeGuests)) {
        keyer.see(name, id);
      }
    }
  }
  const rows = new Map<string, ArtistRow>();
  songs.forEach((song, index) => {
    for (const [side, track] of sides(song)) {
      for (const [name, id, spelling] of creditsOf(track, includeGuests)) {
        const key = keyer.key(name, id);
        const row = rows.get(key) ?? { key, name: spelling, a: 0, b: 0, songsA: [], songsB: [], outOfStep: false };
        rows.set(key, row);
        const list = side === 0 ? row.songsA : row.songsB;
        if (!list.includes(index)) {
          list.push(index);
        }
      }
    }
  });
  const all = [...rows.values()];
  for (const row of all) {
    row.a = row.songsA.length;
    row.b = row.songsB.length;
  }
  flagOutOfStep(all.filter((r) => r.a > 0 && r.b > 0));
  const group = (r: ArtistRow): number => (r.b === 0 ? 0 : r.a === 0 ? 1 : 2);
  return all.sort(
    (x, y) => group(x) - group(y) || y.a + y.b - (x.a + x.b) || x.name.localeCompare(y.name),
  );
}

function flagOutOfStep(shared: readonly ArtistRow[]): void {
  if (shared.length < OUT_OF_STEP_MIN) {
    return;
  }
  const ratios = shared.map((r) => Math.log(r.a / r.b));
  const sorted = [...ratios].sort((x, y) => x - y);
  const middle = sorted.length / 2;
  const median =
    sorted.length % 2 === 1 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  shared.forEach((row, i) => {
    // A hair of slack, so an exact doubling counts despite rounding.
    row.outOfStep = Math.abs(ratios[i]! - median) >= OUT_OF_STEP - 1e-9;
  });
}

function albumCounts(songs: readonly ComparedSong[]): Pick<CompareSummary, "albumsA" | "albumsB" | "albumsBoth"> {
  const keyer = new Keyer();
  const nameOf = (track: Track): string | undefined =>
    track.album === undefined || track.album.trim().length === 0
      ? undefined
      : `${hasArtist(track) ? normaliseArtistName(track.artist) : ""}\u0000${normalise(track.album)}`;
  const all = songs.flatMap((song) => [...song.a, ...song.b]);
  for (const track of all) {
    const name = nameOf(track);
    if (name !== undefined) {
      keyer.see(name, track.albumId);
    }
  }
  const keysOf = (tracks: readonly Track[]): Set<string> =>
    new Set(
      tracks.flatMap((track) => {
        const name = nameOf(track);
        return name !== undefined
          ? [keyer.key(name, track.albumId)]
          : track.albumId !== undefined
            ? [`i:${String(track.albumId)}`]
            : [];
      }),
    );
  const inA = keysOf(songs.flatMap((s) => s.a));
  const inB = keysOf(songs.flatMap((s) => s.b));
  return { albumsA: inA.size, albumsB: inB.size, albumsBoth: [...inA].filter((k) => inB.has(k)).length };
}
