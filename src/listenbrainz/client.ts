import type { SourceCache } from "../sources/cache.js";
import { cacheKey } from "../sources/cache.js";
import type { RecordingIds, SimilarArtistName, SimilarArtists, SimilarSongs, SimilarTrack, SongHint } from "../sources/capabilities.js";
import { SourceError } from "../sources/errors.js";
import { sourceRequest, type SourceHttp } from "../sources/http.js";
import type { Limiter } from "../sources/limiter.js";
import { sameName } from "../sources/names-match.js";
import { checkReply, labsList, parseAcrLookup, parseCanonical, parseLookup, parseSimilarArtists, parseSimilarRecordings, parseValidation } from "./parse.js";

export const ARTIST_ALGORITHM = "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30";
export const RECORDING_ALGORITHM = "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30";

export interface ListenbrainzClient extends SimilarSongs, SimilarArtists {
  /** With a token: validate-token's user name; without: one labs call. */
  check(): Promise<{ user?: string }>;
}

export interface ListenbrainzClientOptions {
  token?: string;
  fetch: typeof fetch;
  limiter: Limiter;
  cache?: SourceCache;
  /** Turns names into MusicBrainz ids. */
  musicbrainz: RecordingIds;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

const API = "https://api.listenbrainz.org/1/";
const LABS = "https://labs.api.listenbrainz.org/";
/** Radiohead, for the tokenless check. */
const CHECK_ARTIST_MBID = "a74b1b7f-71a5-4011-9441-d0b5e4122711";

export function createListenbrainzClient(options: ListenbrainzClientOptions): ListenbrainzClient {
  const { cache, musicbrainz } = options;
  const token = options.token?.trim() || undefined;
  const http: SourceHttp = {
    fetch: options.fetch,
    limiter: options.limiter,
    source: "listenbrainz",
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };
  const headers: Record<string, string> = token ? { Authorization: `Token ${token}` } : {};

  function get(base: string, path: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(path, base);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return sourceRequest(http, { url: url.toString(), headers }, ({ status, body }) => checkReply(status, body));
  }

  function cached<T>(key: string): { value: T[] | null } | undefined {
    if (!cache) return undefined;
    let hit: { value: unknown } | undefined;
    try {
      hit = cache.get<unknown>(key);
    } catch {
      return undefined;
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

  /** A labs question: the list, or undefined when ListenBrainz does not know the reference. */
  async function labs<T>(path: string, param: string, id: string, algorithm: string, parse: (list: Record<string, unknown>[], ref: string) => T[]): Promise<T[] | undefined> {
    try {
      const all = parse(labsList(await get(LABS, path, { [param]: id, algorithm })), id);
      return all.length > 0 ? all : undefined;
    } catch (e) {
      if (e instanceof SourceError && e.kind === "not-found") return undefined;
      throw e;
    }
  }

  /**
   * Looks the pair up by name (a token is needed). It is only a shortcut: a refused token is the
   * error, but a lookup that is not known, slow or down just means no match, and the caller goes on to MusicBrainz.
   */
  async function lookupByName(artist: string, title: string, doubt: { unsettled: boolean }): Promise<string | undefined> {
    if (!token) return undefined;
    let found;
    try {
      found = parseLookup(await get(API, "metadata/lookup/", { artist_name: artist, recording_name: title }));
    } catch (e) {
      if (e instanceof SourceError && e.kind !== "bad-credentials") {
        if (e.kind !== "not-found") doubt.unsettled = true; // a blip is not an answer
        return undefined;
      }
      throw e;
    }
    return found && sameName(found.artist, artist) && sameName(found.title, title) ? found.mbid : undefined;
  }

  /** ListenBrainz's own name lookup (labs, no token): the canonical recording, when the names match. */
  async function acrLookup(artist: string, title: string, doubt: { unsettled: boolean }): Promise<string | undefined> {
    let found;
    try {
      found = parseAcrLookup(labsList(await get(LABS, "acr-lookup/json", { artist_credit_name: artist, recording_name: title })));
    } catch (e) {
      if (e instanceof SourceError && e.kind !== "bad-credentials") {
        if (e.kind !== "not-found") doubt.unsettled = true;
        return undefined;
      }
      throw e;
    }
    return found && sameName(found.artist, artist) && sameName(found.title, title) ? found.mbid : undefined;
  }

  /** Similar songs are keyed by the canonical recording; MusicBrainz may give any recording of the song. */
  async function canonical(id: string): Promise<{ id: string; settled: boolean }> {
    try {
      return { id: parseCanonical(labsList(await get(LABS, "recording-mbid-lookup/json", { recording_mbid: id }))) ?? id, settled: true };
    } catch (e) {
      if (!(e instanceof SourceError) || e.kind === "bad-credentials") throw e;
      // Not known is an answer; a blip is not: use the id now but do not keep it.
      return { id, settled: e.kind === "not-found" };
    }
  }

  /** MusicBrainz is a shortcut here too: any failure but a refused token means "no id from it", and leaves the answer unsettled. */
  async function mbFirst(query: { artist: string; title: string; isrc?: string }, doubt: { unsettled: boolean }): Promise<string | undefined> {
    try {
      return (await musicbrainz.recordingIds(query))?.[0];
    } catch (e) {
      if (e instanceof SourceError && e.kind !== "bad-credentials") {
        doubt.unsettled = true;
        return undefined;
      }
      throw e;
    }
  }

  /** The recording id, and whether the answer is settled (a blip on the way makes it unsettled: neither it nor a miss is kept). */
  async function recordingId(artist: string, title: string, hint: SongHint | undefined): Promise<{ id: string | undefined; unsettled: boolean }> {
    const key = cacheKey("lb.recording-id.v2", artist, title);
    const hit = cached<string>(key);
    if (hit) return { id: hit.value?.[0], unsettled: false };
    const doubt = { unsettled: false };
    let id: string | undefined;
    if (hint?.isrc) {
      const first = await mbFirst({ artist, title, isrc: hint.isrc }, doubt);
      if (first !== undefined) {
        const c = await canonical(first);
        id = c.id;
        if (!c.settled) doubt.unsettled = true;
      }
    }
    id ??= await lookupByName(artist, title, doubt);
    id ??= await acrLookup(artist, title, doubt);
    if (id === undefined) {
      const first = await mbFirst({ artist, title }, doubt);
      if (first !== undefined) {
        const c = await canonical(first);
        id = c.id;
        if (!c.settled) doubt.unsettled = true;
      }
    }
    if (!doubt.unsettled) remember(key, id === undefined ? null : [id]);
    return { id, unsettled: doubt.unsettled };
  }

  async function artistId(name: string): Promise<string | undefined> {
    const key = cacheKey("lb.artist-id", name);
    const hit = cached<string>(key);
    if (hit) return hit.value?.[0];
    const id = (await musicbrainz.artistIds(name))?.[0];
    remember(key, id === undefined ? null : [id]);
    return id;
  }

  const tracksKey = (artist: string, title: string): string => cacheKey("lb.similar-recordings", RECORDING_ALGORITHM, artist, title);

  return {
    async similarTracks(artist, title, limit, hint): Promise<SimilarTrack[] | undefined> {
      if (artist.trim() === "" || title.trim() === "") return undefined;
      const key = tracksKey(artist, title);
      const hit = cached<SimilarTrack>(key);
      if (hit) return hit.value === null ? undefined : hit.value.slice(0, limit);
      const { id, unsettled } = await recordingId(artist, title, hint);
      const all = id === undefined ? undefined : await labs("similar-recordings/json", "recording_mbids", id, RECORDING_ALGORITHM, parseSimilarRecordings);
      // A real answer is kept; a miss after a blip is not "not known".
      if (all !== undefined || !unsettled) remember(key, all ?? null);
      return all?.slice(0, limit);
    },
    hasTracks(artist, title) {
      return cached(tracksKey(artist, title)) !== undefined;
    },
    async similarArtists(name, limit): Promise<SimilarArtistName[] | undefined> {
      if (name.trim() === "") return undefined;
      const key = cacheKey("lb.similar-artists", ARTIST_ALGORITHM, name);
      const hit = cached<SimilarArtistName>(key);
      if (hit) return hit.value === null ? undefined : hit.value.slice(0, limit);
      const id = await artistId(name);
      const all = id === undefined ? undefined : await labs("similar-artists/json", "artist_mbids", id, ARTIST_ALGORITHM, parseSimilarArtists);
      remember(key, all ?? null);
      return all?.slice(0, limit);
    },
    async check() {
      if (token) return parseValidation(await get(API, "validate-token", {}));
      await labs("similar-artists/json", "artist_mbids", CHECK_ARTIST_MBID, ARTIST_ALGORITHM, parseSimilarArtists);
      return {};
    },
  };
}
