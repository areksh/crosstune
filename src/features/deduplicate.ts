/**
 * Duplicate detection for Qobuz tracks.
 *
 * Two tracks are treated as duplicates when they share an ISRC (the same
 * recording) or a normalised artist+title signature (catching remasters and
 * textual variants that ISRC misses -- remasters often get a fresh ISRC).
 * Grouping is transitive: an ISRC link and a signature link chain together.
 *
 * Normalisation deliberately removes only edition *noise* (Remaster, Deluxe,
 * Anniversary, ...) and keeps qualifiers that mark genuinely different
 * recordings (Live, Acoustic, Remix, Extended), so those stay separate.
 *
 * The matching is pure (no network) so it can be tuned against fixtures before
 * spending any live API calls; the few helpers that read or write Qobuz (the
 * all-playlists scan, release-date enrichment, removal across playlists) take
 * an injected client or callback.
 */

import { shortId, type AlbumId, type EntryId, type PlaylistId, type TrackId } from "../services/ids.js";
import { normaliseIsrc } from "../services/isrc.js";
import type { Playlist, Track } from "../services/model.js";
import { DEFAULT_CONCURRENCY, mapWithConcurrency } from "./concurrency.js";

/** The fields duplicate detection and keep-strategies need from a track. */
export interface DedupTrack {
  id: TrackId;
  title: string;
  /** Variant label ("Live", "2011 Remaster"), when there is one. */
  version?: string;
  artist: string;
  isrc?: string;
  album?: string;
  albumId?: AlbumId;
  playlistTrackId?: EntryId;
  bitDepth?: number;
  samplingRate?: number;
  hires?: boolean;
  releaseDate?: string;
  /** When the track was added to the playlist (ISO), where the service says. */
  addedAt?: string;
  /** Album cover URL, for the web UI's optional artwork. */
  image?: string;
}

/** Edition markers that do not distinguish a recording; removed during normalisation. */
const NOISE_WORDS = new Set([
  "remaster",
  "remastered",
  "deluxe",
  "anniversary",
  "reissue",
  "bonus",
  "remasterise",
  "remasterised",
]);

/**
 * Edition markers only in the version part ("Song (Mono)", "Song - Stereo
 * Version"): as plain title words they are the song's name ("Stereo Love").
 */
const VERSION_NOISE_WORDS = new Set(["mono", "stereo"]);

/**
 * Words that are only noise in the presence of a noise marker in the same part
 * (e.g. "Remastered Version", "Deluxe Edition"), but meaningful on their own
 * ("Extended Version").
 */
const CONTEXTUAL_WORDS = new Set(["version", "edition"]);

const YEAR = /^(19|20)\d{2}$/;

/**
 * A word of the text, with where it stands: `inVersion` for a word inside
 * brackets or after a spaced dash ("Song (2011 Remaster)", "Song - Live") --
 * the version label, as services write it into a title -- and `part`, which
 * bracketed or dash-separated piece it is in.
 */
interface Word {
  text: string;
  inVersion: boolean;
  part: number;
}

/** Split folded text into words, noting which are in the version part. */
function wordsOf(folded: string): Word[] {
  const words: Word[] = [];
  const chars = [...folded];
  let depth = 0;
  let afterDash = false;
  let part = 0;
  let word = "";
  const flush = (): void => {
    if (word.length > 0) {
      words.push({ text: word, inVersion: depth > 0 || afterDash, part });
      word = "";
    }
  };
  chars.forEach((char, index) => {
    if (char === "(" || char === "[" || char === "{") {
      flush();
      depth += 1;
      part += 1;
    } else if (char === ")" || char === "]" || char === "}") {
      flush();
      depth = Math.max(0, depth - 1);
      part += 1;
    } else if (
      /[-\u2013\u2014]/.test(char) &&
      depth === 0 &&
      /\s/.test(chars[index - 1] ?? "") &&
      /\s/.test(chars[index + 1] ?? "")
    ) {
      flush();
      afterDash = true;
      part += 1;
    } else if (/[\p{L}\p{M}\p{N}]/u.test(char)) {
      word += char;
    } else {
      flush();
    }
  });
  flush();
  return words;
}

/**
 * Normalise a piece of text (a title or an artist name) for comparison.
 *
 * Lowercases, folds accents, drops bracketing, removes edition noise, strips
 * remaining punctuation, and collapses whitespace. Letters and digits of every
 * script are kept; text that is all punctuation ("!!!") becomes empty.
 *
 * What goes with the noise is kept narrow, because a wrong drop makes two
 * different songs one (and the deduplicator then offers one for deletion):
 * - "version"/"edition" only beside noise in the same bracket or dash part
 *   ("Deluxe Edition", "2011 Remastered Version");
 * - a year only in the version part (in brackets or after a dash) and right
 *   beside a noise word ("(2011 Remaster)", "- Remastered 2012", "- Remaster
 *   (2009)"). A year in the title itself is the song's name ("1979", "Summer
 *   1999") and is never dropped, so a title cannot shrink to nothing by it;
 * - "mono"/"stereo" only in the version part, never as title words.
 */
export function normalise(text: string): string {
  const folded = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip Latin combining diacritical marks
    .normalize("NFC") // recompose what other scripts need (kana, Hangul)
    .toLowerCase();

  const words = wordsOf(folded);
  const isNoise = (word: Word): boolean =>
    NOISE_WORDS.has(word.text) || (word.inVersion && VERSION_NOISE_WORDS.has(word.text));
  const noisyParts = new Set(words.filter(isNoise).map((word) => word.part));
  const isContextual = (word: Word): boolean =>
    CONTEXTUAL_WORDS.has(word.text) && noisyParts.has(word.part);
  // The nearest word on one side that is not itself a dropped "version"/"edition".
  const neighbour = (index: number, step: 1 | -1): Word | undefined => {
    for (let at = index + step; at >= 0 && at < words.length; at += step) {
      const word = words[at]!;
      if (!isContextual(word)) {
        return word;
      }
    }
    return undefined;
  };
  const isEditionYear = (word: Word, index: number): boolean => {
    if (!word.inVersion || !YEAR.test(word.text)) {
      return false;
    }
    const before = neighbour(index, -1);
    const after = neighbour(index, 1);
    return (before !== undefined && isNoise(before)) || (after !== undefined && isNoise(after));
  };

  return words
    .filter((word, index) => !isNoise(word) && !isContextual(word) && !isEditionYear(word, index))
    .map((word) => word.text)
    .join(" ");
}

/** Version labels that name the ordinary recording, so do not set a copy apart. */
const PLAIN_VERSIONS = new Set(["album version", "lp version", "original album version"]);

/** A title with its version label, as the copies of one song share it. */
function titleWithVersion(track: DedupTrack): string {
  return track.version === undefined || PLAIN_VERSIONS.has(normalise(track.version))
    ? track.title
    : `${track.title} (${track.version})`;
}

/** A track's title as shown: with its version label. */
export function displayTitle(track: DedupTrack): string {
  return track.version === undefined ? track.title : `${track.title} (${track.version})`;
}

/**
 * The normalised artist+title signature used to match textual duplicates. The
 * version label counts as part of the title: edition noise in it ("2011
 * Remaster") is ignored as elsewhere, but a live take, a remix or an acoustic
 * version is another song (see {@link findOtherVersions}). A side that is nothing but punctuation ("!!!") or noise ("Remastered") is
 * compared as written, so that such titles are not all the same song.
 */
export function trackSignature(track: DedupTrack): string {
  return `${comparable(track.artist)}\u0000${comparable(titleWithVersion(track))}`;
}

function comparable(text: string): string {
  const normalised = normalise(text);
  return normalised.length > 0 ? normalised : text.trim().toLowerCase();
}

/** What counts as the same song. */
export interface SameSongOptions {
  /**
   * Also count other versions (live, acoustic, remixes: copies differing only
   * by their version label) as the same song. Default off.
   */
  includeVersions?: boolean;
}

/**
 * Group tracks into sets of duplicates.
 *
 * Returns only groups of two or more tracks, ordered by the first appearance of
 * each group; within a group, tracks keep their input order.
 */
export function findDuplicateGroups(
  tracks: readonly DedupTrack[],
  options: SameSongOptions = {},
): DedupTrack[][] {
  const parent = tracks.map((_, i) => i);

  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) {
      root = parent[root]!;
    }
    // Path compression.
    let node = i;
    while (parent[node] !== root) {
      const next = parent[node]!;
      parent[node] = root;
      node = next;
    }
    return root;
  };

  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent[Math.max(ra, rb)] = Math.min(ra, rb);
    }
  };

  // Link each track to the first track seen with the same ISRC and the same
  // signature.
  const firstByKey = new Map<string, number>();
  const linkOn = (key: string | undefined, index: number): void => {
    if (key === undefined || key.length === 0) {
      return;
    }
    const seen = firstByKey.get(key);
    if (seen === undefined) {
      firstByKey.set(key, index);
    } else {
      union(seen, index);
    }
  };

  tracks.forEach((track, index) => {
    // ISRCs as services write them differ in case and hyphens.
    linkOn(track.isrc === undefined ? undefined : `isrc:${normaliseIsrc(track.isrc)}`, index);
    linkOn(`sig:${trackSignature(track)}`, index);
    if (options.includeVersions === true) {
      linkOn(songKey(track), index);
    }
  });

  // Collect members by root, preserving input order.
  const groupsByRoot = new Map<number, DedupTrack[]>();
  tracks.forEach((track, index) => {
    const root = find(index);
    const members = groupsByRoot.get(root);
    if (members === undefined) {
      groupsByRoot.set(root, [track]);
    } else {
      members.push(track);
    }
  });

  return [...groupsByRoot.values()].filter((group) => group.length > 1);
}

/** The artist and title without the version label; undefined without an artist. */
function songKey(track: DedupTrack): string | undefined {
  return track.artist.trim().length === 0
    ? undefined
    : `song:${comparable(track.artist)}\u0000${comparable(track.title)}`;
}

/**
 * Songs held in several *versions*: the same artist and title, but a different
 * version label ("Live", "Acoustic", a remix) and not known to be the same
 * recording. These are not duplicates -- nothing removes them unless the user
 * picks them -- but they look alike in a list, so the tools point them out.
 *
 * Each group lists every copy of the song given, duplicates included, in order;
 * groups are ordered by first appearance.
 */
export function findOtherVersions(tracks: readonly DedupTrack[]): DedupTrack[][] {
  // Which duplicate group each track is in: copies of one recording do not
  // make a second version.
  const recording = new Map<DedupTrack, DedupTrack>();
  for (const group of findDuplicateGroups(tracks)) {
    group.forEach((track) => recording.set(track, group[0]!));
  }
  const byTitle = new Map<string, DedupTrack[]>();
  for (const track of tracks) {
    const key = songKey(track);
    if (key === undefined) {
      continue;
    }
    const members = byTitle.get(key);
    if (members === undefined) {
      byTitle.set(key, [track]);
    } else {
      members.push(track);
    }
  }
  return [...byTitle.values()].filter(
    (group) => new Set(group.map((track) => recording.get(track) ?? track)).size > 1,
  );
}

/** Map a Qobuz track to the dedup shape (missing artist becomes empty). */
export function toDedupTrack(track: Track): DedupTrack {
  return {
    id: track.id,
    title: track.title,
    ...(track.version !== undefined && { version: track.version }),
    artist: track.artist ?? "",
    ...(track.isrc !== undefined && { isrc: track.isrc }),
    ...(track.album !== undefined && { album: track.album }),
    ...(track.albumId !== undefined && { albumId: track.albumId }),
    ...(track.playlistTrackId !== undefined && {
      playlistTrackId: track.playlistTrackId,
    }),
    ...(track.bitDepth !== undefined && { bitDepth: track.bitDepth }),
    ...(track.samplingRate !== undefined && { samplingRate: track.samplingRate }),
    ...(track.hires !== undefined && { hires: track.hires }),
    ...(track.releaseDate !== undefined && { releaseDate: track.releaseDate }),
    ...(track.addedAt !== undefined && { addedAt: track.addedAt }),
    ...(track.image !== undefined && { image: track.image }),
  };
}

/** Find duplicate groups among Qobuz tracks. */
export function deduplicateTracks(
  tracks: readonly Track[],
  options: SameSongOptions = {},
): DedupTrack[][] {
  return findDuplicateGroups(tracks.map(toDedupTrack), options);
}

/**
 * The other versions to point out: none when they count as duplicates anyway.
 * Copies that `resolved` removes are left out, so that no copy is listed both
 * as removed (among the duplicates) and as kept (among the versions).
 */
export function otherVersions(
  tracks: readonly Track[],
  options: SameSongOptions = {},
  resolved: readonly ResolvedGroup[] = [],
): DedupTrack[][] {
  if (options.includeVersions === true) {
    return [];
  }
  const key = (track: DedupTrack): string =>
    track.playlistTrackId === undefined ? `t:${track.id}` : `e:${track.playlistTrackId}`;
  const going = new Set(tracksToRemove(resolved).map(key));
  return findOtherVersions(tracks.map(toDedupTrack).filter((track) => !going.has(key(track))));
}

/** A strategy for choosing which track in a duplicate group to keep. */
export type KeepStrategy =
  | "first-added"
  | "last-added"
  | "highest-quality"
  | "oldest"
  | "newest";

/** All keep strategies, for CLI validation and help. */
export const KEEP_STRATEGIES: readonly KeepStrategy[] = [
  "first-added",
  "last-added",
  "highest-quality",
  "oldest",
  "newest",
];

export function isKeepStrategy(value: unknown): value is KeepStrategy {
  return (KEEP_STRATEGIES as readonly unknown[]).includes(value);
}

/** The words the Deduplicator's form uses for each strategy. */
export const KEEP_LABELS: Record<KeepStrategy, string> = {
  "first-added": "first added",
  "last-added": "last added",
  "highest-quality": "highest quality",
  oldest: "oldest release",
  newest: "newest release",
};

/**
 * Keep strategies applied in order: each later strategy only breaks the ties
 * left by the earlier ones (e.g. highest quality, then the oldest of the
 * equally good copies). A single strategy is a chain of one.
 */
export type KeepChain = readonly KeepStrategy[];

function chainOf(strategy: KeepStrategy | KeepChain): KeepChain {
  return typeof strategy === "string" ? [strategy] : strategy;
}

/** Whether a strategy (or any in a chain) needs release dates, so callers can enrich beforehand. */
export function strategyNeedsReleaseDates(strategy: KeepStrategy | KeepChain): boolean {
  return chainOf(strategy).some((s) => s === "oldest" || s === "newest");
}

/**
 * A resolved duplicate group: its members plus which one is kept.
 *
 * This is the plan the deduplicator produces and a removal step (later) will
 * consume. A UI can edit the keeper between the two -- letting the user
 * override the automatic choice -- without re-running detection.
 *
 * The keeper is named by `keepId`, the track's id, and -- where the members
 * are playlist entries -- by `keepEntryId`, the entry's id. The second is what
 * tells apart several copies of the very same track (same `keepId`, different
 * entries), so that "keep the last added" can mean the later copy. It is
 * absent for favourites, which have no entries (a track is there once), and on
 * plans made before it existed; those still apply by `keepId`, keeping the
 * first entry of that track.
 */
export interface ResolvedGroup {
  tracks: DedupTrack[];
  keepId: TrackId;
  keepEntryId?: EntryId;
}

/**
 * Choose the id of the track to keep from a group, per the given strategy or
 * chain of strategies (later ones break the earlier ones' ties). Ties left at
 * the end keep the earlier member, so the result is stable and predictable.
 * Copies of one track share its id; {@link selectKeeperIndex} says which.
 *
 * @throws {Error} if the group or the chain is empty.
 */
export function selectKeeper(
  group: readonly DedupTrack[],
  strategy: KeepStrategy | KeepChain,
): TrackId {
  return group[selectKeeperIndex(group, strategy)]!.id;
}

/**
 * The index in the group of the member to keep (see {@link selectKeeper}):
 * unlike the track id, it tells apart copies of the very same track.
 *
 * @throws {Error} if the group or the chain is empty.
 */
export function selectKeeperIndex(
  group: readonly DedupTrack[],
  strategy: KeepStrategy | KeepChain,
): number {
  if (group.length === 0) {
    throw new Error("Cannot select a keeper from an empty group");
  }
  const chain = chainOf(strategy);
  if (chain.length === 0) {
    throw new Error("At least one keep strategy is required");
  }
  // Groups preserve fetch order, so a member's index is its position; the
  // added date, where both have one, is what "added" really means.
  const members = group.map((track, index) => ({ track, index }));
  const compare = (a: Member, b: Member): number => {
    for (const step of chain) {
      const result = compareBy(step, a, b);
      if (result !== 0) {
        return result;
      }
    }
    return 0;
  };
  let best = members[0]!;
  for (const member of members.slice(1)) {
    if (compare(member, best) > 0) {
      best = member;
    }
  }
  return best.index;
}

interface Member {
  track: DedupTrack;
  index: number;
}

/** Positive when `a` is preferred over `b` under one strategy; 0 on a tie. */
function compareBy(strategy: KeepStrategy, a: Member, b: Member): number {
  switch (strategy) {
    case "first-added":
      return compareAdded(b, a);
    case "last-added":
      return compareAdded(a, b);
    case "highest-quality":
      return compareQuality(a.track, b.track);
    case "oldest":
      return compareByDate(a.track, b.track, true);
    case "newest":
      return compareByDate(a.track, b.track, false);
  }
}

/**
 * Positive when `a` was added after `b`: by the added date when both have one
 * and they differ, otherwise by position in the playlist.
 */
function compareAdded(a: Member, b: Member): number {
  const da = a.track.addedAt === undefined ? Number.NaN : Date.parse(a.track.addedAt);
  const db = b.track.addedAt === undefined ? Number.NaN : Date.parse(b.track.addedAt);
  if (!Number.isNaN(da) && !Number.isNaN(db) && da !== db) {
    return da - db;
  }
  return a.index - b.index;
}

/** Higher bit depth wins, then higher sampling rate. */
function compareQuality(a: DedupTrack, b: DedupTrack): number {
  return (
    (a.bitDepth ?? 0) - (b.bitDepth ?? 0) ||
    (a.samplingRate ?? 0) - (b.samplingRate ?? 0)
  );
}

/**
 * Compare two tracks by release date. A track with a known date is always
 * preferred over one without; `wantOldest` selects the earlier or later date.
 */
function compareByDate(a: DedupTrack, b: DedupTrack, wantOldest: boolean): number {
  const da = a.releaseDate;
  const db = b.releaseDate;
  if (da === undefined && db === undefined) return 0;
  if (da === undefined) return -1;
  if (db === undefined) return 1;
  if (da === db) return 0;
  const aIsEarlier = da < db;
  return wantOldest ? (aIsEarlier ? 1 : -1) : aIsEarlier ? -1 : 1;
}

/**
 * Fill in missing release dates by fetching each album once via `fetchDate`.
 * Used before an oldest/newest selection when the track list did not carry
 * dates inline. Returns new groups; inputs are not mutated.
 */
export async function enrichReleaseDates(
  groups: readonly DedupTrack[][],
  fetchDate: (albumId: AlbumId) => Promise<string | undefined>,
): Promise<DedupTrack[][]> {
  const cache = new Map<string, string | undefined>();
  const result: DedupTrack[][] = [];
  for (const group of groups) {
    const enrichedGroup: DedupTrack[] = [];
    for (const track of group) {
      if (track.releaseDate !== undefined || track.albumId === undefined) {
        enrichedGroup.push(track);
        continue;
      }
      if (!cache.has(track.albumId)) {
        cache.set(track.albumId, await fetchDate(track.albumId));
      }
      const date = cache.get(track.albumId);
      enrichedGroup.push(date === undefined ? track : { ...track, releaseDate: date });
    }
    result.push(enrichedGroup);
  }
  return result;
}

/** Resolve duplicate groups into a keep/remove plan using the given strategy (or chain). */
export function resolveDuplicateGroups(
  groups: readonly DedupTrack[][],
  strategy: KeepStrategy | KeepChain,
): ResolvedGroup[] {
  return groups.map((tracks) => {
    const keeper = tracks[selectKeeperIndex(tracks, strategy)]!;
    return {
      tracks: [...tracks],
      keepId: keeper.id,
      ...(keeper.playlistTrackId !== undefined && { keepEntryId: keeper.playlistTrackId }),
    };
  });
}

/**
 * The index of the kept entry in a resolved group: the one named by
 * `keepEntryId`, else (an older plan, or no entries) the first carrying
 * `keepId`. A playlist can hold the very same track more than once, so the
 * other entries with that id are duplicates to remove, not further keepers.
 */
export function keptIndex(group: ResolvedGroup): number {
  if (group.keepEntryId !== undefined) {
    const entry = group.tracks.findIndex((track) => track.playlistTrackId === group.keepEntryId);
    if (entry >= 0) {
      return entry;
    }
  }
  return group.tracks.findIndex((track) => track.id === group.keepId);
}

/** The tracks in a resolved group that would be removed (all but the kept entry). */
export function removedTracks(group: ResolvedGroup): DedupTrack[] {
  const kept = keptIndex(group);
  return group.tracks.filter((_, index) => index !== kept);
}

/** All tracks across a plan that would be removed. */
export function tracksToRemove(
  resolved: readonly ResolvedGroup[],
): DedupTrack[] {
  return resolved.flatMap(removedTracks);
}

/** Render a keep/remove plan as a human-readable report. */
export function formatResolutionReport(
  resolved: readonly ResolvedGroup[],
): string {
  if (resolved.length === 0) {
    return "No duplicates found.";
  }
  const removeTotal = resolved.reduce(
    (sum, group) => sum + group.tracks.length - 1,
    0,
  );
  const lines: string[] = [
    `Found ${resolved.length} duplicate group${resolved.length === 1 ? "" : "s"}; keeping 1 each, ${removeTotal} to remove:`,
    "",
  ];
  resolved.forEach((group, index) => {
    const keep = keptIndex(group);
    const kept = group.tracks[keep];
    const heading = kept === undefined ? "" : `${kept.artist} - ${displayTitle(kept)}`;
    lines.push(`${index + 1}. ${heading}`);
    for (const [position, track] of group.tracks.entries()) {
      const marker = position === keep ? "keep" : "drop";
      const album = track.album === undefined ? "" : `  [${track.album}]`;
      lines.push(`   ${marker}  id ${shortId(track.id)}: ${displayTitle(track)}${album}${copyNote(group, track, position)}`);
    }
    lines.push("");
  });
  return lines.join("\n").trimEnd();
}

/**
 * Which copy a line is, when the group holds several of the very same track
 * (so the id alone cannot say): its position in the group and added date.
 */
function copyNote(group: ResolvedGroup, track: DedupTrack, position: number): string {
  if (group.tracks.filter((other) => other.id === track.id).length < 2) {
    return "";
  }
  const added = track.addedAt === undefined ? "" : `, added ${track.addedAt.slice(0, 10)}`;
  return `  (copy ${position + 1} of ${group.tracks.length}${added})`;
}

/** The songs held in several versions, for the CLI; empty text when there are none. */
export function formatOtherVersions(groups: readonly DedupTrack[][]): string {
  if (groups.length === 0) {
    return "";
  }
  const lines = [
    `${groups.length} song${groups.length === 1 ? " is" : "s are"} here in different versions (live, acoustic, remix...). These are kept (--include-versions counts them as duplicates):`,
  ];
  for (const group of groups) {
    lines.push(`   ${group[0]!.artist} - ${group[0]!.title}: ${group.map((t) => t.version ?? "no label").join(", ")}`);
  }
  return lines.join("\n");
}

/** A playlist as the across-playlists scan reports it. */
export interface PlaylistRef {
  id: PlaylistId;
  name: string;
}

/** A playlist with its tracks (in playlist order). */
export interface PlaylistTracks {
  playlist: PlaylistRef;
  tracks: readonly Track[];
}

/** A song (same matching as duplicates) saved in more than one playlist. */
export interface SongAcrossPlaylists {
  /** A representative copy: the first found. */
  track: DedupTrack;
  /** Each playlist holding the song, in scan order, with its copies there. */
  playlists: Array<{ playlist: PlaylistRef; tracks: DedupTrack[] }>;
}

/**
 * Find songs that appear in more than one of the given playlists, matching as
 * {@link findDuplicateGroups} does (ISRC or normalised artist+title, chained).
 * Songs repeated only within one playlist are not listed here; they are that
 * playlist's own duplicates.
 */
export function findSongsAcrossPlaylists(
  lists: readonly PlaylistTracks[],
  options: SameSongOptions = {},
): SongAcrossPlaylists[] {
  const all: DedupTrack[] = [];
  const owner = new Map<DedupTrack, number>();
  lists.forEach((list, listIndex) => {
    for (const track of list.tracks) {
      const entry = toDedupTrack(track);
      all.push(entry);
      owner.set(entry, listIndex);
    }
  });

  const songs: SongAcrossPlaylists[] = [];
  for (const group of findDuplicateGroups(all, options)) {
    const byList = new Map<number, DedupTrack[]>();
    for (const track of group) {
      const listIndex = owner.get(track)!;
      const copies = byList.get(listIndex);
      if (copies === undefined) {
        byList.set(listIndex, [track]);
      } else {
        copies.push(track);
      }
    }
    if (byList.size < 2) {
      continue;
    }
    songs.push({
      track: group[0]!,
      playlists: [...byList.entries()]
        .sort(([a], [b]) => a - b)
        .map(([listIndex, tracks]) => ({ playlist: lists[listIndex]!.playlist, tracks })),
    });
  }
  return songs;
}

/** The client surface the all-playlists scan needs; QobuzClient satisfies it. */
export interface AllPlaylistsClient {
  getUserPlaylists(): Promise<Playlist[]>;
  getPlaylistTracks(playlistId: PlaylistId): Promise<Track[]>;
  getAlbumReleaseDate(albumId: AlbumId): Promise<string | undefined>;
}

/** The result of scanning every playlist. */
export interface AllPlaylistsScan {
  /** Duplicates, and songs in several versions, within each playlist that has some. */
  within: Array<{ playlist: PlaylistRef; groups: ResolvedGroup[]; versions: DedupTrack[][] }>;
  /** Songs saved in more than one playlist; nothing is removed by default. */
  across: SongAcrossPlaylists[];
  /** How many playlists were scanned. */
  playlistCount: number;
}

/**
 * Scan all the user's playlists: each playlist's own duplicates, resolved by
 * `keep` exactly as a single-playlist scan is, plus the songs saved in more
 * than one playlist. Playlists are read through a small pool.
 */
export async function scanAllPlaylists(
  client: AllPlaylistsClient,
  keep: KeepStrategy | KeepChain,
  options: SameSongOptions & { concurrency?: number } = {},
): Promise<AllPlaylistsScan> {
  const playlists = await client.getUserPlaylists();
  const lists: PlaylistTracks[] = await mapWithConcurrency(
    playlists,
    options.concurrency ?? DEFAULT_CONCURRENCY,
    async (playlist) => ({
      playlist: { id: playlist.id, name: playlist.name },
      tracks: await client.getPlaylistTracks(playlist.id),
    }),
  );

  const found = lists
    .map((list) => ({
      playlist: list.playlist,
      tracks: list.tracks,
      groups: deduplicateTracks(list.tracks, options),
    }))
    .filter((entry) => entry.groups.length > 0 || otherVersions(entry.tracks, options).length > 0);
  // Enrich every playlist's groups in one pass, so each album is looked up once.
  let allGroups = found.flatMap((entry) => entry.groups);
  if (strategyNeedsReleaseDates(keep) && allGroups.length > 0) {
    allGroups = await enrichReleaseDates(allGroups, (albumId) =>
      client.getAlbumReleaseDate(albumId),
    );
  }
  let offset = 0;
  const within = found.map((entry) => {
    const groups = allGroups.slice(offset, offset + entry.groups.length);
    offset += entry.groups.length;
    const resolved = resolveDuplicateGroups(groups, keep);
    return { playlist: entry.playlist, groups: resolved, versions: otherVersions(entry.tracks, options, resolved) };
  });

  return { within, across: findSongsAcrossPlaylists(lists, options), playlistCount: lists.length };
}

/** An entry to remove from a playlist. */
export interface PlaylistEntry {
  playlistId: PlaylistId;
  playlistTrackId: EntryId;
}

/**
 * Group playlist entries by playlist (in first-seen order), each entry once,
 * for removal with one request per playlist.
 */
export function entriesByPlaylist(entries: readonly PlaylistEntry[]): Map<PlaylistId, EntryId[]> {
  const byPlaylist = new Map<PlaylistId, EntryId[]>();
  for (const { playlistId, playlistTrackId } of entries) {
    const ids = byPlaylist.get(playlistId) ?? [];
    if (!ids.includes(playlistTrackId)) {
      ids.push(playlistTrackId);
    }
    byPlaylist.set(playlistId, ids);
  }
  return byPlaylist;
}

/**
 * Remove entries from several playlists, one playlist at a time. Returns how
 * many entries were removed.
 */
export async function removePlaylistEntries(
  client: {
    removeTracksFromPlaylist(playlistId: PlaylistId, playlistTrackIds: readonly EntryId[]): Promise<void>;
  },
  entries: readonly PlaylistEntry[],
): Promise<number> {
  let removed = 0;
  for (const [playlistId, ids] of entriesByPlaylist(entries)) {
    await client.removeTracksFromPlaylist(playlistId, ids);
    removed += ids.length;
  }
  return removed;
}

/** Render the songs found in more than one playlist (for the CLI). */
export function formatAcrossPlaylistsReport(songs: readonly SongAcrossPlaylists[]): string {
  if (songs.length === 0) {
    return "No song is in more than one playlist.";
  }
  const lines = [
    `${songs.length} song${songs.length === 1 ? " is" : "s are"} in more than one playlist:`,
    "",
  ];
  songs.forEach((song, index) => {
    lines.push(`${index + 1}. ${song.track.artist} - ${displayTitle(song.track)}`);
    for (const { playlist, tracks } of song.playlists) {
      const copies = tracks.length > 1 ? ` (${tracks.length} copies)` : "";
      lines.push(`   in "${playlist.name}" (id ${shortId(playlist.id)})${copies}`);
    }
    lines.push("");
  });
  return lines.join("\n").trimEnd();
}
