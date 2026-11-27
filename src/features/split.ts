/**
 * Splitting one playlist, or the favourites, into several new playlists.
 *
 * {@link planSplit} (and {@link resolveSplit}, which reads the source first) is
 * the *resolve* step: it groups the songs by decade, genre, artist, the year
 * they were added, quality, or into runs of a length or a song count, and
 * writes nothing. {@link commitSplit} makes the playlists. The source is only
 * read; within a part the songs keep the source's order, repeats included.
 * Local files are left out of every split: no service adds them to a playlist.
 */

import { checkAllOn, shortId, type PlaylistId, type TrackId } from "../services/ids.js";
import type { Playlist, Track } from "../services/model.js";
import type { PlaylistWriterClient } from "./playlist-from-artists.js";
import {
  collectLibrary,
  decadeOf,
  qualityOf,
  UNKNOWN_DECADE,
  type Library,
  type StatsClient,
  type StatsSource,
} from "./stats.js";
import { normaliseArtistName } from "./track-filter.js";

export const SPLIT_WAYS = ["decade", "genre", "artist", "year-added", "quality", "length", "count"] as const;
export type SplitWay = (typeof SPLIT_WAYS)[number];

export type SplitBy =
  | { way: "decade" | "genre" | "year-added" | "quality" }
  | { way: "artist"; top: number; rest: boolean }
  | { way: "length"; minutes: number }
  | { way: "count"; tracks: number };

/** The most playlists one split makes. */
export const MAX_PARTS = 50;
/** More playlists than this need a confirmation. */
export const CONFIRM_PARTS = 20;
export const DEFAULT_TEMPLATE = "{name}: {part}";

/** What an unknown track length counts as when cutting and adding up. */
const UNKNOWN_SECONDS = 240;

export interface SplitPart {
  /** Stable and unique within a plan. */
  key: string;
  label: string;
  name: string;
  trackIds: TrackId[];
  count: number;
  seconds: number;
}

export interface SplitPlan {
  /** The source's label. */
  source: string;
  by: SplitBy;
  parts: SplitPart[];
  /** Songs that went to an "Unknown ..." part. */
  unknown: number;
  /** Songs in no part: by other artists, when the artist split has no "Other artists" part. */
  leftOut: number;
  /** Local files, left out of every part: they cannot be added to a playlist. */
  notCopied: number;
  /** Why there is nothing worth making, when so. */
  note?: string;
}

interface Group {
  key: string;
  label: string;
  tracks: Track[];
}

function seconds(track: Track): number {
  return track.duration ?? UNKNOWN_SECONDS;
}

function inRange(value: number, min: number, max: number, what: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${what} must be a whole number from ${min} to ${max}.`);
  }
}

/** Groups in first-met order, by a key; tracks with no key are returned apart. */
function group(
  tracks: readonly Track[],
  keyOf: (track: Track) => { key: string; label: string } | undefined,
): { groups: Group[]; unplaced: Track[] } {
  const byKey = new Map<string, Group>();
  const unplaced: Track[] = [];
  for (const track of tracks) {
    const found = keyOf(track);
    if (found === undefined) {
      unplaced.push(track);
      continue;
    }
    const existing = byKey.get(found.key);
    if (existing === undefined) {
      byKey.set(found.key, { ...found, tracks: [track] });
    } else {
      existing.tracks.push(track);
    }
  }
  return { groups: [...byKey.values()], unplaced };
}

/** Runs cut in order: a new one starts when the next song would pass the limit. */
function cut(tracks: readonly Track[], weight: (track: Track) => number, limit: number): Group[] {
  const runs: Group[] = [];
  let used = 0;
  for (const track of tracks) {
    const w = weight(track);
    const last = runs[runs.length - 1];
    if (last === undefined || used + w > limit) {
      const n = runs.length + 1;
      runs.push({ key: `part-${n}`, label: `Part ${n}`, tracks: [track] });
      used = w;
    } else {
      last.tracks.push(track);
      used += w;
    }
  }
  return runs;
}

const QUALITY_LABELS = { hires: "Hi-res", cd: "CD quality", other: "Other quality" } as const;
type SplitQuality = keyof typeof QUALITY_LABELS;

/**
 * A song's quality for a split: from its bit depth and rate where known (as
 * {@link qualityOf}), else from the service's tier (TIDAL says only that);
 * undefined when it says neither (Spotify).
 */
function splitQualityOf(track: Track): SplitQuality | undefined {
  const known = qualityOf(track);
  if (known !== "unknown") {
    return known;
  }
  switch (track.quality) {
    case "hires":
      return "hires";
    case "lossless":
      return "cd";
    case "lossy":
      return "other";
    default:
      return undefined;
  }
}

function yearAdded(track: Track): string | undefined {
  const year = (track.addedAt ?? track.favouritedAt)?.slice(0, 4);
  return year !== undefined && /^\d{4}$/.test(year) ? year : undefined;
}

interface Grouped {
  groups: Group[];
  note?: string;
}

function groupBy(tracks: readonly Track[], by: SplitBy): Grouped {
  switch (by.way) {
    case "decade": {
      const { groups, unplaced } = group(tracks, (track) => {
        const key = decadeOf(track.releaseDate);
        return key === UNKNOWN_DECADE ? undefined : { key, label: key };
      });
      groups.sort((a, b) => parseInt(a.key, 10) - parseInt(b.key, 10));
      return { groups: withUnknown(groups, unplaced, "Unknown decade") };
    }
    case "genre": {
      const { groups, unplaced } = group(tracks, (track) => {
        const label = track.genre?.trim() ?? "";
        return label === "" ? undefined : { key: `genre:${label.toLowerCase()}`, label };
      });
      if (groups.length === 0) {
        return {
          groups: [],
          ...(tracks.length > 0 && { note: "None of these songs has a genre: only Qobuz gives one." }),
        };
      }
      groups.sort((a, b) => b.tracks.length - a.tracks.length || a.label.localeCompare(b.label));
      return { groups: withUnknown(groups, unplaced, "Unknown genre") };
    }
    case "year-added": {
      const { groups, unplaced } = group(tracks, (track) => {
        const year = yearAdded(track);
        return year === undefined ? undefined : { key: `year:${year}`, label: year };
      });
      if (groups.length === 0) {
        return {
          groups: [],
          ...(tracks.length > 0 && { note: "These songs do not say when they were added." }),
        };
      }
      groups.sort((a, b) => Number(a.label) - Number(b.label));
      return { groups: withUnknown(groups, unplaced, "Unknown year") };
    }
    case "artist": {
      const { groups, unplaced } = group(tracks, (track) => {
        const key = normaliseArtistName(track.artist ?? "");
        return key === "" ? undefined : { key: `artist:${key}`, label: track.artist!.trim() };
      });
      // Array.prototype.sort is stable: ties stay in first-met order.
      groups.sort((a, b) => b.tracks.length - a.tracks.length);
      const top = groups.slice(0, by.top);
      const others = new Set(groups.slice(by.top).flatMap((g) => g.tracks).concat(unplaced));
      const rest = tracks.filter((track) => others.has(track));
      return {
        groups: by.rest && rest.length > 0 ? [...top, { key: "rest", label: "Other artists", tracks: rest }] : top,
      };
    }
    case "quality": {
      const { groups, unplaced } = group(tracks, (track) => {
        const cls = splitQualityOf(track);
        return cls === undefined ? undefined : { key: `quality:${cls}`, label: QUALITY_LABELS[cls] };
      });
      if (groups.length === 0) {
        return {
          groups: [],
          ...(tracks.length > 0 && { note: "None of these songs says what quality it is: not every service tells." }),
        };
      }
      const order = Object.values(QUALITY_LABELS) as string[];
      groups.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
      return { groups: withUnknown(groups, unplaced, "Unknown quality") };
    }
    case "length":
      return { groups: cut(tracks, seconds, by.minutes * 60) };
    case "count":
      return { groups: cut(tracks, () => 1, by.tracks) };
  }
}

function withUnknown(groups: Group[], unplaced: Track[], label: string): Group[] {
  return unplaced.length > 0 ? [...groups, { key: "unknown", label, tracks: unplaced }] : groups;
}

function checkBy(by: SplitBy): void {
  if (by.way === "artist") {
    inRange(by.top, 1, 50, "The number of artists");
  } else if (by.way === "length") {
    inRange(by.minutes, 1, 1440, "The length in minutes");
  } else if (by.way === "count") {
    inRange(by.tracks, 1, 10000, "The number of songs");
  }
}

function checkTemplate(template: string): void {
  for (const match of template.matchAll(/\{([^{}]*)\}/g)) {
    if (!["name", "part", "n"].includes(match[1]!)) {
      throw new Error(`The name template has an unknown placeholder {${match[1]}}.`);
    }
  }
  if (!template.includes("{part}") && !template.includes("{n}")) {
    throw new Error("The name template needs {part} or {n}, or every playlist would be called the same.");
  }
}

function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

function twoCalled(name: string): Error {
  return new Error(`Two playlists called "${name.trim()}": give each its own name.`);
}

function tooMany(count: number): Error {
  return new Error(
    `That would make ${count} playlists; the most at once is ${MAX_PARTS}. Choose fewer artists or longer parts.`,
  );
}

/** Group a source's songs into the playlists a split would make (pure). */
export function planSplit(
  library: Pick<Library, "label" | "tracks">,
  by: SplitBy,
  template: string = DEFAULT_TEMPLATE,
): SplitPlan {
  checkTemplate(template);
  checkBy(by);
  const tracks = library.tracks.filter((track) => track.other !== "local");
  const { groups, note } = groupBy(tracks, by);
  if (groups.length > MAX_PARTS) {
    throw tooMany(groups.length);
  }
  const parts: SplitPart[] = groups.map((g, index) => ({
    key: g.key,
    label: g.label,
    name: template.replace(/\{(name|part|n)\}/g, (_, placeholder: string) =>
      placeholder === "name" ? library.label : placeholder === "part" ? g.label : String(index + 1),
    ),
    trackIds: g.tracks.map((track) => track.id),
    count: g.tracks.length,
    seconds: g.tracks.reduce((sum, track) => sum + seconds(track), 0),
  }));
  const seen = new Set<string>();
  for (const part of parts) {
    if (seen.has(nameKey(part.name))) {
      throw twoCalled(part.name);
    }
    seen.add(nameKey(part.name));
  }
  const unknown = groups.find((g) => g.key === "unknown")?.tracks.length ?? 0;
  const finalNote = note ?? (parts.length === 1 ? "Everything would go into one playlist." : undefined);
  return {
    source: library.label,
    by,
    parts,
    unknown,
    leftOut: by.way === "artist" ? tracks.length - parts.reduce((sum, p) => sum + p.count, 0) : 0,
    notCopied: library.tracks.length - tracks.length,
    ...(finalNote !== undefined && { note: finalNote }),
  };
}

export interface SplitSourceClient extends StatsClient {
  getPlaylist(playlistId: PlaylistId): Promise<Playlist>;
}

export type SplitSource = Exclude<StatsSource, { type: "everything" }>;

/**
 * Read a source's songs and its name. A playlist the library does not list (a
 * link to someone else's) is asked for by its id, so that its parts are named
 * after it; if that fails, it keeps the name made from its id.
 */
export async function readSplitSource(
  client: SplitSourceClient,
  source: SplitSource,
): Promise<Pick<Library, "label" | "tracks">> {
  const library = await collectLibrary(client, source);
  // collectLibrary's name for a playlist that getUserPlaylists does not list.
  if (source.type !== "playlist" || library.label !== `Playlist ${shortId(source.playlistId)}`) {
    return library;
  }
  try {
    const name = (await client.getPlaylist(source.playlistId)).name.trim();
    return name === "" ? library : { ...library, label: name };
  } catch {
    return library;
  }
}

/** Read a source and plan its split. Writes nothing. */
export async function resolveSplit(
  client: SplitSourceClient,
  source: SplitSource,
  by: SplitBy,
  template?: string,
): Promise<SplitPlan> {
  return planSplit(await readSplitSource(client, source), by, template);
}

export interface SplitChoice {
  name: string;
  trackIds: readonly TrackId[];
}

export interface SplitResult {
  made: { name: string; playlistId: PlaylistId; count: number }[];
  failed: { name: string; error: string; playlistId?: PlaylistId }[];
}

/**
 * Make one new playlist per choice, in order. Everything is checked before the
 * first is made; a playlist that fails is reported and the rest still tried.
 */
export async function commitSplit(
  client: PlaylistWriterClient,
  parts: readonly SplitChoice[],
  options: { isPublic?: boolean } = {},
): Promise<SplitResult> {
  if (parts.length > MAX_PARTS) {
    throw tooMany(parts.length);
  }
  const seen = new Set<string>();
  for (const part of parts) {
    if (part.trackIds.length === 0) {
      throw new Error(`"${part.name.trim()}" has no songs`);
    }
    if (seen.has(nameKey(part.name))) {
      throw twoCalled(part.name);
    }
    seen.add(nameKey(part.name));
  }
  for (const part of parts) {
    // Songs of another service would leave a playlist empty.
    checkAllOn(client, part.trackIds);
  }
  const result: SplitResult = { made: [], failed: [] };
  for (const part of parts) {
    const name = part.name.trim();
    let playlistId: PlaylistId | undefined;
    try {
      const playlist = await client.createPlaylist(name, { isPublic: options.isPublic ?? false });
      playlistId = playlist.id;
      await client.addTracksToPlaylist(playlist.id, part.trackIds);
      result.made.push({ name, playlistId: playlist.id, count: part.trackIds.length });
    } catch (error) {
      result.failed.push({
        name,
        error: error instanceof Error ? error.message : String(error),
        ...(playlistId !== undefined && { playlistId }),
      });
    }
  }
  return result;
}

function clock(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${hours}:${String(minutes).padStart(2, "0")}`;
}

/** "1 song", "2 songs", "1,240 songs" (as the CLI's `count`, which this layer may not import). */
function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n.toLocaleString("en-GB")} ${n === 1 ? noun : plural}`;
}

/** Songs that went to the last, "Unknown ..." playlist (the CLI and the page). */
export function unknownText(by: SplitBy, n: number): string {
  const what =
    by.way === "decade" ? "decade" : by.way === "genre" ? "genre" : by.way === "quality" ? "known quality" : "year";
  return `${count(n, "song")} ${n === 1 ? "has" : "have"} no ${what} and ${n === 1 ? "is" : "are"} in the last playlist.`;
}

/** Songs in no part, by an artist outside the top ones or by none. */
export function leftOutText(n: number): string {
  return n === 1
    ? "1 song by another artist, or none, is left out."
    : `${count(n, "song")} by other artists, or none, are left out.`;
}

/** Local files, in no part. */
export function notCopiedText(n: number): string {
  return n === 1
    ? "1 local file is left out: it cannot be added to a playlist."
    : `${count(n, "local file")} are left out: they cannot be added to a playlist.`;
}

/** The CLI's report of a plan. */
export function formatSplit(plan: SplitPlan): string {
  const lines = plan.parts.map((p) => `  ${p.name}  ${count(p.count, "song")}, ${clock(p.seconds)}`);
  if (plan.leftOut > 0) {
    lines.push(leftOutText(plan.leftOut));
  }
  if (plan.unknown > 0) {
    lines.push(unknownText(plan.by, plan.unknown));
  }
  if (plan.notCopied > 0) {
    lines.push(notCopiedText(plan.notCopied));
  }
  if (plan.note !== undefined) {
    lines.push(plan.note);
  }
  return lines.join("\n");
}
