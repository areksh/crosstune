import type { LastfmCache } from "./cache.js";
import { cacheKey } from "./cache.js";
import type { Limiter } from "./limiter.js";
import {
  checkReply,
  LastfmError,
  parseSimilarArtists,
  parseSimilarTracks,
  parseUser,
  type LastfmUser,
  type SimilarArtistName,
  type SimilarTrack,
} from "./parse.js";

export interface LastfmSimilar {
  /** undefined: Last.fm does not know the song. */
  similarTracks(artist: string, title: string, limit: number): Promise<SimilarTrack[] | undefined>;
  similarArtists(name: string, limit: number): Promise<SimilarArtistName[] | undefined>;
  /** Whether an answer is cached (no request made). */
  hasTracks(artist: string, title: string): boolean;
}

export interface LastfmClient extends LastfmSimilar {
  check(): Promise<LastfmUser>;
}

export interface LastfmClientOptions {
  apiKey: string;
  username: string;
  fetch: typeof fetch;
  limiter: Limiter;
  cache?: LastfmCache;
  sleep?: (ms: number) => Promise<void>;
  /** How long one request may take; {@link REQUEST_TIMEOUT_MS} unless a test says otherwise. */
  timeoutMs?: number;
}

const ENDPOINT = "https://ws.audioscrobbler.com/2.0/";
const RETRY_WAITS_MS = [1000, 2000, 4000];
/** A request that has not answered by then is given up as unavailable (and retried). */
export const REQUEST_TIMEOUT_MS = 10_000;
/** A stored answer is the full list; callers ask for this many and slice. */
const FULL = 30;

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createLastfmClient(options: LastfmClientOptions): LastfmClient {
  const { apiKey, username, limiter, cache } = options;
  const sleep = options.sleep ?? realSleep;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

  async function requestOnce(params: Record<string, string>): Promise<Record<string, unknown>> {
    await limiter.take();
    const url = new URL(ENDPOINT);
    for (const [k, v] of Object.entries({ ...params, api_key: apiKey, format: "json" })) url.searchParams.set(k, v);
    let status: number;
    let body: unknown;
    try {
      const res = await options.fetch(url.toString(), {
        headers: { "User-Agent": "crosstune" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = res.status;
      body = await res.json().catch(() => undefined);
    } catch {
      // Node's own message can carry the URL, and the URL carries the key.
      throw new LastfmError("unavailable", "Last.fm is not answering just now.");
    }
    return checkReply(status, body);
  }

  async function request(params: Record<string, string>): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await requestOnce(params);
      } catch (e) {
        const retryable = e instanceof LastfmError && (e.kind === "rate-limited" || e.kind === "unavailable");
        const wait = RETRY_WAITS_MS[attempt];
        if (!retryable || wait === undefined) throw e;
        await sleep(wait);
      }
    }
  }

  /** A stored list, or null for "Last.fm does not know it"; anything else is a miss. */
  function cached<T>(key: string): { value: T[] | null } | undefined {
    if (!cache) return undefined;
    let hit: { value: unknown } | undefined;
    try {
      hit = cache.get<unknown>(key);
    } catch {
      return undefined; // the cache is disposable
    }
    if (hit === undefined || (hit.value !== null && !Array.isArray(hit.value))) return undefined;
    return hit as { value: T[] | null };
  }

  function remember(key: string, value: unknown): void {
    if (!cache) return;
    try {
      cache.set(key, value);
    } catch {
      // the cache is disposable
    }
  }

  async function lookup<T>(key: string, params: Record<string, string>, parse: (b: Record<string, unknown>) => T[], limit: number): Promise<T[] | undefined> {
    const hit = cached<T>(key);
    if (hit) return hit.value === null ? undefined : hit.value.slice(0, limit);
    let all: T[];
    try {
      all = parse(await request({ ...params, limit: String(Math.max(limit, FULL)), autocorrect: "1" }));
    } catch (e) {
      if (e instanceof LastfmError && e.kind === "not-found") {
        remember(key, null);
        return undefined;
      }
      throw e;
    }
    remember(key, all);
    return all.slice(0, limit);
  }

  return {
    similarTracks: (artist, title, limit) =>
      lookup(cacheKey("track.getsimilar", artist, title), { method: "track.getsimilar", artist, track: title }, parseSimilarTracks, limit),
    similarArtists: (name, limit) =>
      lookup(cacheKey("artist.getsimilar", name), { method: "artist.getsimilar", artist: name }, parseSimilarArtists, limit),
    hasTracks(artist, title) {
      return cached(cacheKey("track.getsimilar", artist, title)) !== undefined;
    },
    async check() {
      try {
        return parseUser(await request({ method: "user.getinfo", user: username }));
      } catch (e) {
        if (e instanceof LastfmError && e.kind === "not-found") {
          throw new LastfmError("no-user", "Last.fm does not know this user.");
        }
        throw e;
      }
    },
  };
}
