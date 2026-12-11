/**
 * The cache (ADR-0023): `GET /api/cache` shows each kind's time, its default,
 * the size kept and the limit; `PUT /api/cache` changes any of them;
 * `POST /api/cache/reset` goes back to the defaults; `POST /api/cache/clear`
 * empties it, or one kind (`{ kind }`, `playlists` for the saved playlists).
 */

import type { CacheSettingsStore } from "../cli/cache-store.js";
import { CACHE_DEFAULT_DAYS, CACHE_KINDS, CACHE_LABELS, CacheSettingsError, readCacheSettings, type CacheKind, type CacheSettings } from "../settings/cache.js";
import type { ApiRequest, ApiResponse } from "./router.js";

export const CACHE_PREFIX = "/api/cache";

export interface CacheDeps {
  settings: CacheSettingsStore;
  /** Bytes kept in the cache folder. */
  size(): number;
  clear(kind?: CacheKind | "playlists"): void;
}

function view(settings: CacheSettings, deps: CacheDeps): ApiResponse {
  return {
    status: 200,
    body: {
      kinds: CACHE_KINDS.map((kind) => ({ kind, label: CACHE_LABELS[kind], days: settings.days[kind], defaultDays: CACHE_DEFAULT_DAYS[kind] })),
      playlists: settings.playlists,
      maxMegabytes: settings.maxMegabytes,
      sizeBytes: deps.size(),
    },
  };
}

const isClearable = (kind: unknown): kind is CacheKind | "playlists" =>
  kind === "playlists" || (typeof kind === "string" && (CACHE_KINDS as readonly string[]).includes(kind));

export async function cacheRoutes(req: ApiRequest, deps: CacheDeps): Promise<ApiResponse | undefined> {
  if (req.path === CACHE_PREFIX && req.method === "GET") {
    return view(deps.settings.read(), deps);
  }
  if (req.path === CACHE_PREFIX && req.method === "PUT") {
    try {
      return view(deps.settings.update(req.body), deps);
    } catch (error) {
      if (error instanceof CacheSettingsError) {
        return { status: 400, body: { error: error.message } };
      }
      throw error;
    }
  }
  if (req.path === `${CACHE_PREFIX}/reset` && req.method === "POST") {
    // Every field set back to its default, so nothing is left stored.
    const defaults = readCacheSettings(undefined);
    deps.settings.update({ days: defaults.days, playlists: defaults.playlists, maxMegabytes: defaults.maxMegabytes });
    return view(deps.settings.read(), deps);
  }
  if (req.path === `${CACHE_PREFIX}/clear` && req.method === "POST") {
    const kind = typeof req.body === "object" && req.body !== null ? (req.body as Record<string, unknown>)["kind"] : undefined;
    if (kind !== undefined && !isClearable(kind)) {
      return { status: 400, body: { error: `Unknown cache kind: ${String(kind)}` } };
    }
    deps.clear(kind);
    return view(deps.settings.read(), deps);
  }
  return undefined;
}
