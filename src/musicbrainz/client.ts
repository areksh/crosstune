import type { SourceCache } from "../sources/cache.js";
import { cacheKey } from "../sources/cache.js";
import type { RecordingIds } from "../sources/capabilities.js";
import { SourceError, sourceError } from "../sources/errors.js";
import { sourceRequest, type SourceHttp } from "../sources/http.js";
import type { Limiter } from "../sources/limiter.js";
import { sameName } from "../sources/names-match.js";
import { checkReply, parseArtists, parseRecordings, type MbArtist, type MbRecording } from "./parse.js";

export interface MusicbrainzClient extends RecordingIds {
  /** One known ISRC lookup: throws a SourceError when MusicBrainz cannot be reached. */
  check(): Promise<void>;
}

export interface MusicbrainzClientOptions {
  fetch: typeof fetch;
  limiter: Limiter;
  cache?: SourceCache;
  sleep?: (ms: number) => Promise<void>;
  /** How long one request may take; the shared default unless a test says otherwise. */
  timeoutMs?: number;
}

const BASE = "https://musicbrainz.org/ws/2/";
/** Radiohead, "Creep": a fixed ISRC MusicBrainz has long known (checked live 2026-12-11). */
const CHECK_ISRC = "GBAYE9200070";
const SEARCH_LIMIT = "10";

/** Escapes what Lucene's query syntax reads as an operator, so a name is only ever a name. */
export function luceneEscape(text: string): string {
  return text.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, "\\$&");
}

const ISRC_SHAPE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;

/** An ISRC as MusicBrainz takes it (no hyphens or spaces, upper case), or undefined when it is not one. */
function normaliseIsrc(isrc: string | undefined): string | undefined {
  const plain = (isrc ?? "").replace(/[\s-]/g, "").toUpperCase();
  return ISRC_SHAPE.test(plain) ? plain : undefined;
}

export function createMusicbrainzClient(options: MusicbrainzClientOptions): MusicbrainzClient {
  const { limiter, cache } = options;
  const http: SourceHttp = {
    fetch: options.fetch,
    limiter,
    source: "musicbrainz",
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };

  function request(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    const url = new URL(path, BASE);
    for (const [k, v] of Object.entries({ ...params, fmt: "json" })) url.searchParams.set(k, v);
    return sourceRequest(http, { url: url.toString() }, ({ status, body }) => checkReply(status, body));
  }

  /** A stored list, or null for "not known"; anything else is a miss. The cache is disposable. */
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

  /** The parsed list for a question, from the cache or MusicBrainz; undefined when it does not know. */
  async function lookup<T>(key: string, path: string, params: Record<string, string>, parse: (b: Record<string, unknown>) => T[]): Promise<T[] | undefined> {
    const hit = cached<T>(key);
    if (hit) return hit.value === null ? undefined : hit.value;
    let all: T[];
    try {
      all = parse(await request(path, params));
    } catch (e) {
      if (e instanceof SourceError && e.kind === "not-found") {
        remember(key, null);
        return undefined;
      }
      throw e;
    }
    remember(key, all.length > 0 ? all : null); // an empty answer is "not known", kept the shorter time
    return all.length > 0 ? all : undefined;
  }

  const byIsrc = (isrc: string): Promise<MbRecording[] | undefined> =>
    lookup(cacheKey("mb.isrc", isrc), `isrc/${encodeURIComponent(isrc)}`, { inc: "artist-credits" }, parseRecordings);

  const exact = (list: MbRecording[], artist: string, title: string): string[] | undefined => {
    const ids = list.filter((r) => sameName(r.title, title) && sameName(r.artist, artist)).map((r) => r.id);
    return ids.length > 0 ? ids : undefined;
  };

  return {
    async recordingIds({ artist, title, isrc: rawIsrc }) {
      if (artist.trim() === "" || title.trim() === "") return undefined;
      const isrc = normaliseIsrc(rawIsrc);
      if (isrc !== undefined) {
        // Undefined when the ISRC leaves nothing: the caller goes on to names (without the ISRC).
        const found = await byIsrc(isrc);
        return found && exact(found, artist, title);
      }
      const found = await lookup(
        cacheKey("mb.recording", artist, title),
        "recording",
        { query: `recording:"${luceneEscape(title)}" AND artist:"${luceneEscape(artist)}"`, limit: SEARCH_LIMIT },
        parseRecordings,
      );
      return found && exact(found, artist, title);
    },
    async artistIds(name) {
      if (name.trim() === "") return undefined;
      const found: MbArtist[] | undefined = await lookup(
        cacheKey("mb.artist", name),
        "artist",
        { query: `artist:"${luceneEscape(name)}"`, limit: SEARCH_LIMIT },
        parseArtists,
      );
      const same = found?.filter((a) => sameName(a.name, name)) ?? [];
      return same.length === 1 ? [same[0]!.id] : undefined;
    },
    async check() {
      // A real request every time: a check that a cache answers proves nothing about MusicBrainz.
      let found: MbRecording[];
      try {
        found = parseRecordings(await request(`isrc/${CHECK_ISRC}`, { inc: "artist-credits" }));
      } catch (e) {
        if (e instanceof SourceError && e.kind === "not-found") throw sourceError("musicbrainz", "unavailable");
        throw e;
      }
      if (found.length === 0) throw sourceError("musicbrainz", "unavailable");
    },
  };
}
