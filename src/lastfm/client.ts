import type { SourceCache } from "../sources/cache.js";
import { cacheKey } from "../sources/cache.js";
import type { SimilarArtists, SimilarSongs } from "../sources/capabilities.js";
import { SourceError, sourceError } from "../sources/errors.js";
import { sourceRequest, type SourceHttp } from "../sources/http.js";
import type { Limiter } from "../sources/limiter.js";
import {
  checkReply,
  parseSimilarArtists,
  parseSimilarTracks,
  parseUser,
  type LastfmUser,
} from "./parse.js";

export type LastfmClient = SimilarSongs & SimilarArtists & { check(): Promise<LastfmUser> };

export interface LastfmClientOptions {
  apiKey: string;
  username: string;
  fetch: typeof fetch;
  limiter: Limiter;
  cache?: SourceCache;
  sleep?: (ms: number) => Promise<void>;
  /** How long one request may take; the shared default unless a test says otherwise. */
  timeoutMs?: number;
}

const ENDPOINT = "https://ws.audioscrobbler.com/2.0/";
/** A stored answer is the full list; callers ask for this many and slice. */
const FULL = 30;

export function createLastfmClient(options: LastfmClientOptions): LastfmClient {
  const { apiKey, username, limiter, cache } = options;

  const http: SourceHttp = {
    fetch: options.fetch,
    limiter,
    source: "lastfm",
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };

  function request(params: Record<string, string>): Promise<Record<string, unknown>> {
    const url = new URL(ENDPOINT);
    for (const [k, v] of Object.entries({ ...params, api_key: apiKey, format: "json" })) url.searchParams.set(k, v);
    return sourceRequest(http, { url: url.toString() }, ({ status, body }) => checkReply(status, body));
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
      if (e instanceof SourceError && e.kind === "not-found") {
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
        if (e instanceof SourceError && e.kind === "not-found") {
          throw sourceError("lastfm", "no-user");
        }
        throw e;
      }
    },
  };
}
