/**
 * Suggest songs: what Last.fm says sounds like a playlist's songs, ranked.
 *
 * Seeds are chosen from the playlist, each is put to Last.fm, and the answers
 * are pooled: a song several seeds point to outranks one strong single match.
 * Pure over a minimal Last.fm client; finding the songs on a service is a
 * separate step.
 */

import type { SimilarSongs, SimilarTrack } from "../sources/capabilities.js";
import { tagId } from "../services/ids.js";
import type { ServiceName } from "../services/names.js";
import type { Track, TrackId } from "../services/model.js";
import { mapWithConcurrency } from "./concurrency.js";
import { normalise, trackSignature } from "./deduplicate.js";
import { sameArtist } from "./match.js";
import { baseTitle, takeWords, withoutFeaturing } from "./song-text.js";
import { labelled, nameExclusion, trackExclusion, type TrackFilter } from "./track-filter.js";

export const SEED_CAPS = [50, 100, 250, 500, "all"] as const;
export type SeedCap = (typeof SEED_CAPS)[number];
export const DEFAULT_SEED_CAP: SeedCap = 100;
export const SUGGEST_COUNT = { min: 1, max: 100, fallback: 25 } as const;
/** How many similar songs one seed asks Last.fm for. */
export const SIMILAR_PER_SEED = 30;

const ASK_CONCURRENCY = 4;

export interface SeedSong {
  artist: string;
  title: string;
  /** Carried from the track when it has one; a source may find the song by it. */
  isrc?: string;
}

/**
 * The songs to ask about: one per song (the first copy), never a local file,
 * episode, video or a track without an artist; over a cap, spread evenly over
 * the whole playlist, in playlist order.
 */
export function chooseSeeds(tracks: readonly Track[], cap: SeedCap | number): SeedSong[] {
  const seen = new Set<string>();
  const songs: SeedSong[] = [];
  for (const track of tracks) {
    if (track.other !== undefined || track.artist === undefined || track.artist.trim() === "") {
      continue;
    }
    const signature = trackSignature({
      id: track.id,
      title: track.title,
      ...(track.version === undefined ? {} : { version: track.version }),
      artist: track.artist,
    });
    if (seen.has(signature)) continue;
    seen.add(signature);
    songs.push({ artist: track.artist, title: track.title, ...(track.isrc !== undefined && { isrc: track.isrc }) });
  }
  if (cap === "all" || songs.length <= cap) return songs;
  return Array.from({ length: cap }, (_, i) => songs[Math.floor((i * songs.length) / cap)]!);
}

/** The key two names share when they are the same song. */
export function songKey(artist: string, title: string): string {
  return `${normalise(artist)}\u0000${baseTitle(withoutFeaturing(title))}`;
}

/**
 * {@link songKey}, remembering each artist and each title it has worked out:
 * one ranking meets the same names many times, and normalising is not cheap.
 */
function songKeys(): (artist: string, title: string) => string {
  const artists = new Map<string, string>();
  const titles = new Map<string, string>();
  return (artist, title) => {
    let a = artists.get(artist);
    if (a === undefined) {
      a = normalise(artist);
      artists.set(artist, a);
    }
    let t = titles.get(title);
    if (t === undefined) {
      t = baseTitle(withoutFeaturing(title));
      titles.set(title, t);
    }
    return `${a}\u0000${t}`;
  };
}

export interface SeedAnswer {
  seed: SeedSong;
  /** undefined: Last.fm does not know the seed. */
  similar: SimilarTrack[] | undefined;
}

/** Ask Last.fm about each seed. A `SourceError` stops the run and propagates. */
export async function askSeeds(
  client: Pick<SimilarSongs, "similarTracks">,
  seeds: readonly SeedSong[],
  onEach?: () => void,
): Promise<SeedAnswer[]> {
  return mapWithConcurrency(seeds, ASK_CONCURRENCY, async (seed) => {
    const similar = await client.similarTracks(seed.artist, seed.title, SIMILAR_PER_SEED, { isrc: seed.isrc });
    onEach?.();
    return { seed, similar };
  });
}

export interface Candidate {
  artist: string;
  title: string;
  /** The sum of the matches of the distinct seeds naming it. */
  score: number;
  votes: number;
  /** The highest single match. */
  best: number;
  /** The seeds that named it, strongest match first. */
  because: SeedSong[];
}

interface Pooled {
  candidate: Candidate;
  order: number;
  matches: { seed: SeedSong; match: number; at: number }[];
  seedKeys: Set<string>;
}

/**
 * Pool the answers into candidates, best first (score, then votes, then the
 * strongest match, then first appearance). Songs the playlist holds (any
 * track, not only seeds) and what the filter names are left out.
 */
export function rankCandidates(
  answers: readonly SeedAnswer[],
  playlist: readonly Track[],
  filter: TrackFilter,
): Candidate[] {
  const keyOf = songKeys();
  const held = new Set<string>();
  for (const track of playlist) {
    if (track.artist !== undefined) held.add(keyOf(track.artist, track.title));
  }
  const pool = new Map<string, Pooled>();
  const excluded = new Set<string>();
  let at = 0;
  for (const { seed, similar } of answers) {
    const seedKey = keyOf(seed.artist, seed.title);
    for (const found of similar ?? []) {
      const key = keyOf(found.artist, found.title);
      if (held.has(key) || excluded.has(key)) continue;
      let entry = pool.get(key);
      if (entry === undefined) {
        if (nameExclusion(found.artist, found.title, filter) !== undefined) {
          excluded.add(key);
          continue;
        }
        entry = {
          candidate: {
            artist: found.artist,
            title: found.title,
            score: 0,
            votes: 0,
            best: 0,
            because: [],
          },
          order: pool.size,
          matches: [],
          seedKeys: new Set(),
        };
        pool.set(key, entry);
      }
      if (entry.seedKeys.has(seedKey)) continue;
      entry.seedKeys.add(seedKey);
      entry.matches.push({ seed, match: found.match, at: at++ });
      entry.candidate.score += found.match;
      entry.candidate.votes += 1;
      entry.candidate.best = Math.max(entry.candidate.best, found.match);
    }
  }
  return [...pool.values()]
    .map((entry) => {
      const because = [...entry.matches]
        .sort((a, b) => b.match - a.match || a.at - b.at)
        .map((m) => m.seed);
      return { ...entry, candidate: { ...entry.candidate, because } };
    })
    .sort(
      (a, b) =>
        b.candidate.score - a.candidate.score ||
        b.candidate.votes - a.candidate.votes ||
        b.candidate.best - a.candidate.best ||
        a.order - b.order,
    )
    .map((entry) => entry.candidate);
}

// ---- Finding the ranked songs on the user's service ----

const SEARCH_LIMIT = 10;
const FIND_WINDOW = 4;
const MAX_OPTIONS = 8;

export interface SuggestSearchClient {
  readonly name: ServiceName;
  searchTracks(query: string, limit?: number): Promise<Track[]>;
}

export type SuggestGrade = "exact" | "likely";

export interface SongSuggestion {
  candidate: Candidate;
  grade: SuggestGrade;
  track: Track;
  /** The other tracks that fit, `track` first. */
  options: Track[];
}

/** A track that only names an artist, for asking {@link sameArtist} about a candidate. */
function artistOnly(artist: string): Track {
  // The id is a placeholder: sameArtist reads names only.
  return { id: tagId<TrackId>("qobuz", "candidate"), title: "", artist };
}

function isSubset(a: readonly string[], b: readonly string[]): boolean {
  return a.every((word) => b.includes(word));
}

/**
 * Grade what a search for a candidate returned: exact (the song, as the
 * candidate's artist), likely (a different take, an artist that only
 * overlaps, a title that is near) or undefined (nothing fits). A result is
 * read as "Title (Version)": Qobuz and TIDAL keep "Live" or "Remix" in the
 * version, Spotify in the title.
 */
export function gradeResults(
  candidate: Pick<Candidate, "artist" | "title">,
  results: readonly Track[],
): Omit<SongSuggestion, "candidate"> | undefined {
  const base = baseTitle(candidate.title);
  const wanted = takeWords(candidate.title);
  const artist = normalise(candidate.artist);
  const asked = artistOnly(candidate.artist);
  const usable = results.filter((r) => r.other === undefined && r.streamable !== false);
  const fits: Track[] = [];
  const near: Track[] = [];
  const named = new Map<Track, string>();
  for (const result of usable) {
    if (!sameArtist(result, asked)) continue;
    const full = labelled(result.title, result.version);
    named.set(result, full);
    const title = baseTitle(full);
    if (title === base) fits.push(result);
    else if (title.length > 0 && base.length > 0 && (title.includes(base) || base.includes(title))) {
      near.push(result);
    }
  }
  const options = (first: Track): Track[] =>
    [first, ...[...fits, ...near].filter((t) => t !== first)].slice(0, MAX_OPTIONS);
  const plain = fits.find((fit) => isSubset(takeWords(named.get(fit)!), wanted));
  if (plain !== undefined) {
    const same = plain.artist !== undefined && normalise(plain.artist) === artist;
    return { grade: same ? "exact" : "likely", track: plain, options: options(plain) };
  }
  const first = fits[0] ?? near[0];
  return first === undefined ? undefined : { grade: "likely", track: first, options: options(first) };
}

export interface FindOptions {
  playlist: readonly Track[];
  filter: TrackFilter;
  /** Tracks already suggested, by earlier batches. */
  exclude: readonly TrackId[];
  want: number;
  /** Called after each window with how many suggestions there are so far. */
  onFound?: (found: number) => void;
}

export interface FoundBatch {
  suggestions: SongSuggestion[];
  /** Candidates looked at that the service has no song for. */
  missing: number;
  /** Candidates looked at: the next call takes `candidates.slice(searched)`. */
  searched: number;
}

const signatureOf = (track: Track): string =>
  trackSignature({
    id: track.id,
    title: track.title,
    ...(track.version === undefined ? {} : { version: track.version }),
    artist: track.artist ?? "",
  });

/**
 * Walk the ranking, searching the service in windows of up to four, until
 * `want` suggestions are collected or the candidates run out. A song the
 * playlist or the batch already has, or the filter excludes, is dropped. A
 * failing search stops the batch and propagates. `searched` stops at the
 * candidate that completed the batch, so a window's later answers are never
 * lost to the next call.
 */
export async function findSuggestions(
  client: SuggestSearchClient,
  candidates: readonly Candidate[],
  options: FindOptions,
): Promise<FoundBatch> {
  const taken = new Set<string>(options.exclude);
  const signatures = new Set<string>();
  for (const track of options.playlist) {
    taken.add(track.id);
    if (track.artist !== undefined) signatures.add(signatureOf(track));
  }
  const suggestions: SongSuggestion[] = [];
  let missing = 0;
  let searched = 0;
  while (searched < candidates.length && suggestions.length < options.want) {
    const window = candidates.slice(searched, searched + FIND_WINDOW);
    const graded = await mapWithConcurrency(window, FIND_WINDOW, async (candidate) => {
      const results = await client.searchTracks(`${candidate.artist} ${candidate.title}`, SEARCH_LIMIT);
      return gradeResults(candidate, results);
    });
    for (const [index, found] of graded.entries()) {
      searched += 1;
      if (found === undefined) {
        missing += 1;
      } else {
        const { track } = found;
        const signature = signatureOf(track);
        if (
          !taken.has(track.id) &&
          !signatures.has(signature) &&
          trackExclusion(track, options.filter) === undefined
        ) {
          taken.add(track.id);
          signatures.add(signature);
          suggestions.push({ candidate: window[index]!, ...found });
        }
      }
      if (suggestions.length >= options.want) break;
    }
    options.onFound?.(Math.min(suggestions.length, options.want));
  }
  return { suggestions, missing, searched };
}

export interface SuggestPlan {
  suggestions: SongSuggestion[];
  /** Seeds asked. */
  seeds: number;
  /** Seeds Last.fm does not know. */
  unknown: number;
  /** Candidates after ranking. */
  candidates: number;
  /** Candidates looked for with no song on the service. */
  missing: number;
}

export interface SuggestProgress {
  asked(done: number, total: number): void;
  found(done: number, want: number): void;
}

/** Choose seeds, ask Last.fm, rank, and find up to `count` of the ranking on the service. */
export async function suggestSongs(
  lastfm: Pick<SimilarSongs, "similarTracks">,
  client: SuggestSearchClient,
  playlist: readonly Track[],
  options: { cap: SeedCap; count: number; filter: TrackFilter },
  progress?: SuggestProgress,
): Promise<SuggestPlan> {
  const seeds = chooseSeeds(playlist, options.cap);
  let done = 0;
  const answers = await askSeeds(lastfm, seeds, () => {
    done += 1;
    progress?.asked(done, seeds.length);
  });
  const unknown = answers.filter((answer) => answer.similar === undefined).length;
  const candidates = rankCandidates(answers, playlist, options.filter);
  const batch = await findSuggestions(client, candidates, {
    playlist,
    filter: options.filter,
    exclude: [],
    want: options.count,
    onFound: (found) => progress?.found(found, options.count),
  });
  return {
    suggestions: batch.suggestions,
    seeds: seeds.length,
    unknown,
    candidates: candidates.length,
    missing: batch.missing,
  };
}
