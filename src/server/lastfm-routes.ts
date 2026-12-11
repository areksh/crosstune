/**
 * Last.fm: `GET /api/lastfm` reads the masked settings, `PUT /api/lastfm`
 * checks a username and API key with Last.fm and then saves them,
 * `POST /api/lastfm/check` checks what is saved, `POST /api/lastfm/off`
 * removes it and the cache, and `POST /api/lastfm/clear-cache` empties the
 * cache. The key is never in a response: every body is {@link publicLastfm}
 * or a fixed sentence of ours.
 */

import { LastfmError, type LastfmErrorKind } from "../lastfm/parse.js";
import { checkLastfm, publicLastfm, type LastfmConfig } from "../lastfm/settings.js";
import type { LastfmClient } from "../lastfm/client.js";
import { SettingsError } from "../settings/model.js";
import type { LastfmStore } from "../cli/lastfm-store.js";
import type { ApiRequest, ApiResponse } from "./router.js";

export const LASTFM_PREFIX = "/api/lastfm";

export interface LastfmDeps {
  store: LastfmStore;
  /** The client for what is saved; undefined when Last.fm is off. */
  client(): LastfmClient | undefined;
  /** A client for a pair not yet saved, to check it. */
  clientFor(config: LastfmConfig): LastfmClient;
  clearCache(): void;
}

const STATUS_BY_KIND: Record<LastfmErrorKind, number> = {
  "bad-key": 400,
  "pro-required": 403,
  "no-user": 400,
  "not-found": 404,
  "rate-limited": 429,
  unavailable: 502,
};

const fail = (status: number, error: string, kind?: string): ApiResponse => ({ status, body: { error, ...(kind !== undefined && { kind }) } });

export function failed(error: unknown): ApiResponse {
  if (error instanceof LastfmError) {
    return fail(STATUS_BY_KIND[error.kind], error.message, error.kind);
  }
  throw error;
}

/** @throws {SettingsFileError} when the settings file cannot be used. */
export async function lastfmRoutes(req: ApiRequest, deps: LastfmDeps): Promise<ApiResponse | undefined> {
  const { store } = deps;
  if (req.path === LASTFM_PREFIX && req.method === "GET") {
    return { status: 200, body: publicLastfm(store.read()) };
  }
  if (req.path === LASTFM_PREFIX && req.method === "PUT") {
    let config: LastfmConfig;
    try {
      config = checkLastfm(req.body);
    } catch (error) {
      if (error instanceof SettingsError) return fail(400, error.message);
      throw error;
    }
    try {
      const { playcount } = await deps.clientFor(config).check();
      store.write(config);
      return { status: 200, body: { ...publicLastfm(config), playcount } };
    } catch (error) {
      return failed(error);
    }
  }
  if (req.path === `${LASTFM_PREFIX}/check` && req.method === "POST") {
    const client = deps.client();
    if (client === undefined) return fail(409, "Last.fm is not turned on.", "not-on");
    try {
      const { username, playcount } = await client.check();
      return { status: 200, body: { username, playcount } };
    } catch (error) {
      return failed(error);
    }
  }
  if (req.path === `${LASTFM_PREFIX}/off` && req.method === "POST") {
    store.write(undefined);
    deps.clearCache();
    return { status: 200, body: publicLastfm(undefined) };
  }
  if (req.path === `${LASTFM_PREFIX}/clear-cache` && req.method === "POST") {
    deps.clearCache();
    return { status: 200, body: { cleared: true } };
  }
  return fail(404, "not found");
}
