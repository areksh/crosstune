/**
 * What the routes of every fact source share: a {@link SourceError} as the
 * response it deserves. The body is a fixed sentence of ours, never a
 * source's text.
 */

import { SourceError, type SourceErrorKind } from "../sources/errors.js";
import type { SectionStore, SourceRegistry } from "../cli/source-store.js";
import type { LastfmConfig } from "../lastfm/settings.js";
import type { ListenbrainzConfig } from "../listenbrainz/settings.js";
import type { MusicbrainzConfig } from "../musicbrainz/settings.js";
import type { FactSourceName } from "../sources/names.js";
import type { ApiRequest, ApiResponse } from "./router.js";

const STATUS_BY_KIND: Record<SourceErrorKind, number> = {
  "bad-credentials": 400,
  "pro-required": 403,
  "no-user": 400,
  "not-found": 404,
  "rate-limited": 429,
  unavailable: 502,
};

export function failed(error: unknown): ApiResponse {
  if (error instanceof SourceError) {
    return { status: STATUS_BY_KIND[error.kind], body: { error: error.message, kind: error.kind } };
  }
  throw error;
}

/** What the settings routes of every fact source work with. */
export interface SourceDeps {
  registry: SourceRegistry;
  stores: {
    lastfm: SectionStore<LastfmConfig>;
    listenbrainz: SectionStore<ListenbrainzConfig>;
    musicbrainz: SectionStore<MusicbrainzConfig>;
  };
}

export const fail = (status: number, error: string, kind?: string): ApiResponse => ({ status, body: { error, ...(kind !== undefined && { kind }) } });

/**
 * `POST <prefix>/off` (remove the section and the cache) and
 * `POST <prefix>/clear-cache`, the same for every source; undefined for any
 * other path.
 */
export function offAndClearRoutes(
  req: ApiRequest,
  prefix: string,
  source: FactSourceName,
  deps: SourceDeps,
  offView: unknown,
): ApiResponse | undefined {
  if (req.method !== "POST") return undefined;
  if (req.path === `${prefix}/off`) {
    deps.stores[source].write(undefined);
    deps.registry.clearCache(source);
    return { status: 200, body: offView };
  }
  if (req.path === `${prefix}/clear-cache`) {
    deps.registry.clearCache(source);
    return { status: 200, body: { cleared: true } };
  }
  return undefined;
}
