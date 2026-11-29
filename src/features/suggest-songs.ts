/**
 * Suggest songs: what Last.fm says sounds like a playlist's songs, ranked.
 *
 * Seeds are chosen from the playlist, each is put to Last.fm, and the answers
 * are pooled: a song several seeds point to outranks one strong single match.
 * Pure over a minimal Last.fm client; finding the songs on a service is a
 * separate step.
 */

import type { LastfmSimilar } from "../lastfm/client.js";
import type { SimilarTrack } from "../lastfm/parse.js";
import type { Track } from "../services/model.js";
import { mapWithConcurrency } from "./concurrency.js";
import { normalise, trackSignature } from "./deduplicate.js";
import { baseTitle, withoutFeaturing } from "./song-text.js";
import { nameExclusion, type TrackFilter } from "./track-filter.js";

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
}

/**
 * The songs to ask about: one per song (the first copy), never a local file,
 * episode, video or a track without an artist; over a cap, spread evenly over
 * the whole playlist, in playlist order.
 */
export function chooseSeeds(tracks: readonly Track[], cap: SeedCap): SeedSong[] {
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
    songs.push({ artist: track.artist, title: track.title });
  }
  if (cap === "all" || songs.length <= cap) return songs;
  return Array.from({ length: cap }, (_, i) => songs[Math.floor((i * songs.length) / cap)]!);
}

/** The key two names share when they are the same song. */
export function songKey(artist: string, title: string): string {
  return `${normalise(artist)}\u0000${baseTitle(withoutFeaturing(title))}`;
}

export interface SeedAnswer {
  seed: SeedSong;
  /** undefined: Last.fm does not know the seed. */
  similar: SimilarTrack[] | undefined;
}

/** Ask Last.fm about each seed. A `LastfmError` stops the run and propagates. */
export async function askSeeds(
  client: Pick<LastfmSimilar, "similarTracks">,
  seeds: readonly SeedSong[],
  onEach?: () => void,
): Promise<SeedAnswer[]> {
  return mapWithConcurrency(seeds, ASK_CONCURRENCY, async (seed) => {
    const similar = await client.similarTracks(seed.artist, seed.title, SIMILAR_PER_SEED);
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
  const held = new Set<string>();
  for (const track of playlist) {
    if (track.artist !== undefined) held.add(songKey(track.artist, track.title));
  }
  const pool = new Map<string, Pooled>();
  const excluded = new Set<string>();
  let at = 0;
  for (const { seed, similar } of answers) {
    const seedKey = songKey(seed.artist, seed.title);
    for (const found of similar ?? []) {
      const key = songKey(found.artist, found.title);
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
