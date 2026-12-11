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
 * Artists are who a song is by: its main artist, and with `includeCredits` its
 * joint artists and guests as Remove artists finds them (`artist-match.ts`).
 * Co-credits are off by default: services list collaborators, engineers and
 * publishers there, and a co-credit on a song both sides have is not an
 * artist only one has. A song's credits are those of all its copies.
 * Within one service a main artist is matched by its id; across services,
 * where ids never match, artists match by normalised name.
 *
 * As with every tool this is split into resolve (reading both sides into a
 * {@link ComparePlan}) and the writes, which reuse the existing write paths;
 * {@link compareTracks} is the pure core.
 */

import { labelOf } from "../services/errors.js";
import { parseId, shortId, type EntryId, type PlaylistId } from "../services/ids.js";
import type { Playlist, Track } from "../services/model.js";
import { guestNamesOf } from "./artist-match.js";
import { FAVOURITES_LABEL, groupCopies } from "./combine.js";
import { DEFAULT_CONCURRENCY, mapWithConcurrency } from "./concurrency.js";
import { findOtherVersions, normalise, toDedupTrack, type DedupTrack } from "./deduplicate.js";
import type { PlaylistRemoval } from "./playlist-manager.js";
import { normaliseArtistName } from "./track-filter.js";
import { compareQuality } from "./upgrade.js";

/** One side of a comparison: the favourites or one playlist. */
export type CompareSide = { type: "favourites" } | { type: "playlist"; playlistId: PlaylistId };

/** A side's tracks, with the name it is shown under. */
export interface CompareInput {
  label: string;
  side: CompareSide;
  tracks: readonly Track[];
}

export interface CompareOptions {
  /**
   * Count a song for its co-credits too: joint artists and guests (credited, or
   * "feat." in the title). Default off: a song is its main artist's.
   */
  includeCredits?: boolean;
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
  /** `i:<artist id>` (within one service, or to tell two of one name apart), else `n:<normalised name>`. */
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

  const services = new Set(
    [a.side, b.side].flatMap((side) =>
      side.type === "playlist" ? [typeof side.playlistId === "string" ? parseId(side.playlistId)?.service : undefined] : [],
    ),
  );
  // The favourites are compared only on one service (the route refuses them on all).
  const oneService = services.size <= 1;
  const artists = artistRows(songs, options.includeCredits ?? false, oneService);
  const albums = albumCounts(songs, oneService);
  const onlyA = songs.filter((s) => s.b.length === 0).length;
  const onlyB = songs.filter((s) => s.a.length === 0).length;
  const both = songs.length - onlyA - onlyB;
  return {
    labels: [a.label, b.label],
    sides: [a.side, b.side],
    songs,
    artists,
    versions: versionPairs(songs),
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
  return hasArtist(track) && isSong(track) ? track : { ...track, artist: `\u0000${String(track.id)}` };
}

/** Not an episode, a video or a local file: those are listed, never matched by name, copied or removed. */
function isSong(track: Track): boolean {
  return track.other === undefined;
}

function hasArtist(track: Track): track is Track & { artist: string } {
  return track.artist !== undefined && track.artist.trim().length > 0;
}

/**
 * Keys names and ids. Within one service (the user's decision: ids are the
 * safer match there) a name with an id is keyed by its id, so one artist
 * spelled two ways is one, and two of one name are two; a name seen without
 * an id takes the id it has elsewhere when it has exactly one.
 *
 * Across services ids never match, so names do: a name is keyed by itself,
 * unless one service has two or more ids for it, which makes it two artists
 * (or albums), each keyed by its id.
 */
class Keyer {
  readonly #ids = new Map<string, Map<string, Set<string>>>();
  readonly #oneService: boolean;

  constructor(oneService: boolean) {
    this.#oneService = oneService;
  }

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
    const known = [...(this.#ids.get(name)?.values() ?? [])];
    if (this.#oneService) {
      if (id !== undefined) {
        return `i:${String(id)}`;
      }
      const ids = new Set(known.flatMap((set) => [...set]));
      return ids.size === 1 ? `i:${[...ids][0]!}` : `n:${name}`;
    }
    const ambiguous = known.some((ids) => ids.size > 1);
    return ambiguous && id !== undefined ? `i:${String(id)}` : `n:${name}`;
  }
}

/** Who a track is by, as `[normalised name, id?, spelling]`. */
function creditsOf(track: Track, includeCredits: boolean): Array<[string, unknown, string]> {
  const credits: Array<[string, unknown, string]> = [];
  if (!isSong(track)) {
    return credits;
  }
  if (hasArtist(track)) {
    credits.push([normaliseArtistName(track.artist), track.artistId, track.artist]);
  }
  const others = includeCredits ? [...(track.jointArtists ?? []), ...guestNamesOf(track)] : [];
  for (const name of others) {
    if (name.trim().length > 0) {
      credits.push([normaliseArtistName(name), undefined, name.trim()]);
    }
  }
  return credits;
}

function artistRows(songs: readonly ComparedSong[], includeCredits: boolean, oneService: boolean): ArtistRow[] {
  const keyer = new Keyer(oneService);
  const copiesOf = (song: ComparedSong): Track[] => [...song.a, ...song.b];
  for (const song of songs) {
    for (const track of copiesOf(song)) {
      for (const [name, id] of creditsOf(track, includeCredits)) {
        keyer.see(name, id);
      }
    }
  }
  const rows = new Map<string, ArtistRow>();
  songs.forEach((song, index) => {
    // Who the song is by, from every copy of it: one copy may credit more.
    const credits = new Map<string, string>();
    for (const track of copiesOf(song)) {
      for (const [name, id, spelling] of creditsOf(track, includeCredits)) {
        const key = keyer.key(name, id);
        if (!credits.has(key)) {
          credits.set(key, spelling);
        }
      }
    }
    for (const [key, spelling] of credits) {
      const row = rows.get(key) ?? { key, name: spelling, a: 0, b: 0, songsA: [], songsB: [], outOfStep: false };
      rows.set(key, row);
      if (song.a.length > 0) {
        row.songsA.push(index);
      }
      if (song.b.length > 0) {
        row.songsB.push(index);
      }
    }
  });
  const all = [...rows.values()];
  for (const row of all) {
    row.a = row.songsA.length;
    row.b = row.songsB.length;
  }
  flagOutOfStep(all.filter((r) => r.a > 0 && r.b > 0));
  return sortArtistRows(all);
}

/** Only in A, only in B, then in both; each by song count, then name, then key. */
export function sortArtistRows(rows: ArtistRow[]): ArtistRow[] {
  const group = (r: ArtistRow): number => (r.b === 0 ? 0 : r.a === 0 ? 1 : 2);
  return rows.sort(
    (x, y) =>
      group(x) - group(y) ||
      y.a + y.b - (x.a + x.b) ||
      x.name.localeCompare(y.name) ||
      (x.key < y.key ? -1 : x.key > y.key ? 1 : 0),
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

function albumCounts(
  songs: readonly ComparedSong[],
  oneService: boolean,
): Pick<CompareSummary, "albumsA" | "albumsB" | "albumsBoth"> {
  const keyer = new Keyer(oneService);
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

/** Which side, by letter. */
export type Which = "a" | "b";

/** The reads a comparison needs. */
export interface CompareClient {
  getFavoriteTracks(): Promise<Track[]>;
  getPlaylistTracks(playlistId: PlaylistId): Promise<Track[]>;
  getUserPlaylists(): Promise<Playlist[]>;
}

/** A side could not be read; `cause` is the service's error. */
export class CompareReadError extends Error {
  readonly side: Which;
  readonly label: string;

  constructor(side: Which, label: string, cause: unknown) {
    super(`Could not read ${label}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "CompareReadError";
    this.side = side;
    this.label = label;
  }
}

/** Why two sides cannot be compared, or undefined if they can. */
export function sidesProblem(a: CompareSide, b: CompareSide): string | undefined {
  if (a.type === "favourites" && b.type === "favourites") {
    return "compare the favourites with a playlist, not with themselves";
  }
  if (a.type === "playlist" && b.type === "playlist" && a.playlistId === b.playlistId) {
    return "choose two different playlists: that is the same playlist twice";
  }
  return undefined;
}

/**
 * Read both sides (at once) and compare them (nothing is written).
 *
 * @throws {Error} if {@link sidesProblem} rejects the sides.
 * @throws {CompareReadError} naming the side that could not be read.
 */
export async function resolveCompare(
  client: CompareClient,
  a: CompareSide,
  b: CompareSide,
  options: CompareOptions = {},
): Promise<ComparePlan> {
  const problem = sidesProblem(a, b);
  if (problem !== undefined) {
    throw new Error(problem);
  }
  const sides = [a, b] as const;
  const playlists = sides.some((s) => s.type === "playlist") ? await client.getUserPlaylists() : [];
  const names = new Map(playlists.map((p) => [p.id, p.name]));
  const serviceOf = (id: PlaylistId) => (typeof id === "string" ? parseId(id)?.service : undefined);
  const services = new Set(sides.flatMap((s) => (s.type === "playlist" ? [serviceOf(s.playlistId)] : [])));
  const labelFor = (side: CompareSide): string => {
    if (side.type === "favourites") {
      return FAVOURITES_LABEL;
    }
    const service = serviceOf(side.playlistId);
    const where = services.size > 1 && service !== undefined ? ` on ${labelOf(service)}` : "";
    return `${names.get(side.playlistId) ?? `Playlist ${shortId(side.playlistId)}`}${where}`;
  };
  const [inA, inB] = await mapWithConcurrency(
    [
      { side: a, which: "a" as Which },
      { side: b, which: "b" as Which },
    ],
    DEFAULT_CONCURRENCY,
    async ({ side, which }): Promise<CompareInput> => {
      const label = labelFor(side);
      try {
        const tracks =
          side.type === "favourites" ? await client.getFavoriteTracks() : await client.getPlaylistTracks(side.playlistId);
        return { label, side, tracks };
      } catch (error) {
        throw new CompareReadError(which, label, error);
      }
    },
  );
  return compareTracks(inA!, inB!, options);
}

/** Every copy of the given songs on one side, to remove; never from the favourites. */
export function removalOf(plan: ComparePlan, from: Which, songs: readonly number[]): PlaylistRemoval {
  const side = plan.sides[from === "a" ? 0 : 1];
  if (side.type !== "playlist") {
    throw new Error("nothing is removed from your favourites here");
  }
  const entries: EntryId[] = [];
  for (const index of songs) {
    const song = plan.songs[index];
    for (const copy of song === undefined ? [] : song[from]) {
      if (isSong(copy) && copy.playlistTrackId !== undefined && !entries.includes(copy.playlistTrackId)) {
        entries.push(copy.playlistTrackId);
      }
    }
  }
  return { playlistId: side.playlistId, entries };
}

/** The songs (indexes, in order) the given artist rows have on one side. */
export function songsOfArtists(plan: ComparePlan, on: Which, keys: readonly string[]): number[] {
  const wanted = new Set(keys);
  const songs = new Set(
    plan.artists.filter((row) => wanted.has(row.key)).flatMap((row) => (on === "a" ? row.songsA : row.songsB)),
  );
  return [...songs].sort((x, y) => x - y);
}

/** One copy (the first) of each given song `to` lacks, from the other side, in order. */
export function copiesFor(plan: ComparePlan, to: Which, songs: readonly number[]): Track[] {
  const from: Which = to === "a" ? "b" : "a";
  return songs.flatMap((index) => {
    const song = plan.songs[index];
    const copy = song === undefined || song[to].length > 0 ? undefined : song[from].find(isSong);
    return copy === undefined ? [] : [copy];
  });
}

/** What makes `to` like the other side: the songs it lacks, and the songs only it has. */
export function makeLike(plan: ComparePlan, to: Which): { add: Track[]; remove: PlaylistRemoval } {
  const from: Which = to === "a" ? "b" : "a";
  const all = plan.songs.map((_, i) => i);
  const onlyHere = all.filter((i) => plan.songs[i]![from].length === 0);
  return { add: copiesFor(plan, to, all), remove: removalOf(plan, to, onlyHere) };
}

/** The comparison as text, for the CLI. */
export function formatCompare(plan: ComparePlan): string {
  const [a, b] = plan.labels;
  const { summary } = plan;
  const lines = [
    `${a}: ${plural(summary.songsA, "song")} · ${b}: ${plural(summary.songsB, "song")} · ${summary.both} in both (${Math.round(summary.overlap * 100)}%)`,
    `Artists: ${summary.artistsA} in ${a}, ${summary.artistsB} in ${b}, ${summary.artistsBoth} in both`,
    `Albums: ${summary.albumsA} in ${a}, ${summary.albumsB} in ${b}, ${summary.albumsBoth} in both`,
  ];
  const section = (title: string, rows: readonly string[]): void => {
    if (rows.length > 0) {
      lines.push("", `${title} (${rows.length}):`, ...rows.map((row) => `  ${row}`));
    }
  };
  section(
    `Artists only in ${a}`,
    plan.artists.filter((r) => r.b === 0).map((r) => `${r.name} (${plural(r.a, "song")})`),
  );
  section(
    `Artists only in ${b}`,
    plan.artists.filter((r) => r.a === 0).map((r) => `${r.name} (${plural(r.b, "song")})`),
  );
  section(
    "Out of step",
    plan.artists.filter((r) => r.outOfStep).map((r) => `${r.name}: ${r.a} in ${a}, ${r.b} in ${b}`),
  );
  const songLine = (song: ComparedSong): string =>
    `${song.artist === undefined ? "" : `${song.artist} - `}${song.title}`;
  section(`Songs only in ${a}`, plan.songs.filter((s) => s.b.length === 0).map(songLine));
  section(`Songs only in ${b}`, plan.songs.filter((s) => s.a.length === 0).map(songLine));
  const quality = (track: Track | undefined): string =>
    track?.bitDepth === undefined ? "unknown quality" : `${track.bitDepth}-bit/${track.samplingRate ?? "?"} kHz`;
  section(
    "Other versions",
    plan.versions.map((pair) => {
      if (pair.kind === "quality") {
        const song = plan.songs[pair.song]!;
        return `${songLine(song)}: ${quality(song.a[0])} in ${a}, ${quality(song.b[0])} in ${b}`;
      }
      const version = (index: number, side: Which): string => plan.songs[index]![side][0]?.version ?? "original";
      return `${songLine(plan.songs[pair.a]!)}: ${version(pair.a, "a")} in ${a}, ${version(pair.b, "b")} in ${b}`;
    }),
  );
  return lines.join("\n");
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Songs both hold in another quality, and other versions of one song across the sides. */
function versionPairs(songs: readonly ComparedSong[]): VersionPair[] {
  const pairs: VersionPair[] = [];
  songs.forEach((song, index) => {
    const best = (copies: readonly Track[]): Track | undefined =>
      copies
        .filter((t) => t.bitDepth !== undefined && t.samplingRate !== undefined)
        .sort((x, y) => compareQuality(y, x))[0];
    const a = best(song.a);
    const b = best(song.b);
    const order = a === undefined || b === undefined ? 0 : compareQuality(a, b);
    if (order !== 0) {
      pairs.push({ kind: "quality", song: index, better: order > 0 ? "a" : "b" });
    }
  });
  const onlyIn = songs.flatMap((song, index) =>
    song.a.length === 0 || song.b.length === 0 ? [{ index, side: song.a.length > 0 ? "a" : "b", dedup: toDedupTrack(song.a[0] ?? song.b[0]!) }] : [],
  );
  const byDedup = new Map<DedupTrack, (typeof onlyIn)[number]>(onlyIn.map((one) => [one.dedup, one]));
  for (const group of findOtherVersions(onlyIn.map((one) => one.dedup))) {
    const members = group.map((d) => byDedup.get(d)!);
    for (const inA of members.filter((m) => m.side === "a")) {
      for (const inB of members.filter((m) => m.side === "b")) {
        pairs.push({ kind: "version", a: inA.index, b: inB.index });
      }
    }
  }
  return pairs;
}
