/**
 * Suggest songs, in batches the page drives, under `/api/suggest-songs/`:
 * `seeds` chooses the songs to ask Last.fm about, `ask` warms the cache for up
 * to 25 of them, and `find` ranks what the answers name and searches the
 * service for the next few. All are `POST`s on the playlist's own service. The
 * commit is the ordinary `POST /api/commit` with tool `suggest-songs`.
 */

import {
  askSeeds,
  chooseSeeds,
  findSuggestions,
  rankCandidates,
  SEED_CAPS,
  type SeedCap,
  type SeedSong,
} from "../features/suggest-songs.js";
import { SourceError } from "../sources/errors.js";
import type { MusicService } from "../services/service.js";
import { checkAllOn, readId, type PlaylistId, type TrackId } from "../services/ids.js";
import { isSuggestFrom, SUGGEST_SOURCES, type SuggestFrom } from "../settings/model.js";
import { SOURCE_LABELS } from "../sources/names.js";
import { failed } from "./source-routes.js";
import { neverOf, parseFilterInput } from "./filter-input.js";
import type { ApiDeps, ApiRequest, ApiResponse } from "./router.js";

export const SUGGEST_PREFIX = "/api/suggest-songs/";

const MAX_ASK = 25;
/** The most seeds one run holds: `seeds` never returns more, `find` takes no more. */
export const MAX_SEEDS = 5000;
const MAX_TEXT = 300;
const MAX_ISRC = 20;
const MAX_FIND_WANT = 10;
const MAX_EXCLUDE = 5000;

const fail = (status: number, error: string, code?: string): ApiResponse => ({
  status,
  body: { error, ...(code !== undefined && { code }) },
});
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

function parseSeeds(raw: unknown, max: number): Parsed<SeedSong[]> {
  if (!Array.isArray(raw) || raw.length < 1) return bad("seeds must be a list of songs");
  if (raw.length > max) return bad(`seeds can hold at most ${max} songs`);
  const seeds: SeedSong[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item["artist"] !== "string" ||
      typeof item["title"] !== "string" ||
      item["artist"].length > MAX_TEXT ||
      item["title"].length > MAX_TEXT
    ) {
      return bad(`each seed needs an artist and a title of at most ${MAX_TEXT} characters`);
    }
    const isrc = item["isrc"];
    if (isrc !== undefined && (typeof isrc !== "string" || isrc.length > MAX_ISRC)) {
      return bad(`a seed's isrc must be text of at most ${MAX_ISRC} characters`);
    }
    seeds.push({ artist: item["artist"], title: item["title"], ...(isrc !== undefined && { isrc }) });
  }
  return { ok: true, value: seeds };
}

/**
 * How many seeds a second the source answers: Last.fm 4; ListenBrainz 1 with a
 * token (two requests a seed at 2 a second) and 1/2 without one (two requests
 * a seed, a name lookup and a similar-songs call, at 1 a second).
 */
function asksPerSecond(from: SuggestFrom, deps: ApiDeps): number {
  if (from === "lastfm") return 4;
  return deps.sources?.stores?.listenbrainz.read()?.token !== undefined ? 1 : 1 / 2;
}

function parsePlaylist(raw: unknown): PlaylistId | undefined {
  return readId<PlaylistId>(raw);
}

function parseWhole(raw: unknown, name: string, min: number, max: number): Parsed<number> {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= min && raw <= max
    ? { ok: true, value: raw }
    : bad(`${name} must be a whole number from ${min} to ${max}`);
}

/** @throws {SettingsFileError} @throws {ServiceError} (both answered by `handleApi`). */
export async function suggestSongsRoutes(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse | undefined> {
  if (req.method !== "POST") return undefined;
  const action = req.path.slice(SUGGEST_PREFIX.length);
  if (action !== "seeds" && action !== "ask" && action !== "find") return undefined;
  const service = deps.service as MusicService;
  const body = req.body;
  if (!isRecord(body)) return fail(400, "the body must be an object");
  const rawFrom = body["from"];
  if (rawFrom !== undefined && !isSuggestFrom(rawFrom)) return fail(400, `from must be one of: ${SUGGEST_SOURCES.join(", ")}`);
  const from: SuggestFrom = rawFrom ?? deps.settings?.read().settings.defaults.suggestFrom ?? "lastfm";
  const client = deps.sources?.registry.similarSongs(from);
  if (client === undefined) {
    return { status: 409, body: { error: `${SOURCE_LABELS[from]} is off. Turn it on in Settings.`, code: "source-off", source: from } };
  }
  try {
    if (action === "ask") {
      const seeds = parseSeeds(body["seeds"], MAX_ASK);
      if (!seeds.ok) return fail(400, seeds.error);
      const answers = await askSeeds(client, seeds.value);
      const unknown = answers.filter((answer) => answer.similar === undefined).length;
      return { status: 200, body: { answered: answers.length - unknown, unknown } };
    }

    const playlistId = parsePlaylist(body["playlistId"]);
    if (playlistId === undefined) return fail(400, "playlistId must be a playlist id");

    if (action === "seeds") {
      const cap = body["cap"];
      if (!SEED_CAPS.some((allowed) => allowed === cap)) return fail(400, `cap must be one of ${SEED_CAPS.join(", ")}`);
      checkAllOn(service, [playlistId]);
      const tracks = await service.getPlaylistTracks(playlistId);
      let seeds = chooseSeeds(tracks, cap as SeedCap);
      // "all" on a very large playlist: spread MAX_SEEDS evenly, as a numeric cap does.
      if (seeds.length > MAX_SEEDS) seeds = chooseSeeds(tracks, MAX_SEEDS);
      const uncached = seeds.filter((seed) => !client.hasTracks(seed.artist, seed.title)).length;
      return { status: 200, body: { seeds, uncached, perSecond: asksPerSecond(from, deps) } };
    }

    const seeds = parseSeeds(body["seeds"], MAX_SEEDS);
    if (!seeds.ok) return fail(400, seeds.error);
    const skip = parseWhole(body["skip"], "skip", 0, Number.MAX_SAFE_INTEGER);
    if (!skip.ok) return fail(400, skip.error);
    const want = parseWhole(body["want"], "want", 1, MAX_FIND_WANT);
    if (!want.ok) return fail(400, want.error);
    const rawExclude = body["exclude"] ?? [];
    if (!Array.isArray(rawExclude) || rawExclude.length > MAX_EXCLUDE) return fail(400, "exclude must be a list of track ids");
    const exclude: TrackId[] = [];
    for (const item of rawExclude) {
      const id = readId<TrackId>(item);
      if (id === undefined) return fail(400, "exclude must be a list of track ids");
      exclude.push(id);
    }
    const ignoreNever = body["ignoreNever"];
    if (ignoreNever !== undefined && typeof ignoreNever !== "boolean") return fail(400, "ignoreNever must be true or false");
    const filter = parseFilterInput({ ignoreNever: ignoreNever === true }, neverOf(deps));
    if (!filter.ok) return fail(400, filter.error);

    checkAllOn(service, [playlistId]);
    const playlist = await service.getPlaylistTracks(playlistId);
    const answers = await askSeeds(client, seeds.value);
    // Ranked as the run's first find ranked it: the songs this run suggested (and
    // the user then added) count as not yet held, so `skip` still points at the
    // same place. They stay out of the batch through `exclude` and the playlist.
    const excluded = new Set<string>(exclude);
    const candidates = rankCandidates(
      answers,
      playlist.filter((track) => !excluded.has(track.id)),
      filter.value,
    );
    const found = await findSuggestions(service, candidates.slice(skip.value), {
      playlist,
      filter: filter.value,
      exclude,
      want: want.value,
    });
    const next = skip.value + found.searched;
    return {
      status: 200,
      body: {
        suggestions: found.suggestions,
        missing: found.missing,
        next: next < candidates.length ? next : null,
        candidates: candidates.length,
      },
    };
  } catch (error) {
    if (error instanceof SourceError) return failed(error);
    throw error;
  }
}
