/**
 * Last.fm: `GET /api/lastfm` reads the masked settings, `PUT /api/lastfm`
 * checks a username and API key with Last.fm and then saves them,
 * `POST /api/lastfm/check` checks what is saved, `POST /api/lastfm/off`
 * removes it and the cache, and `POST /api/lastfm/clear-cache` empties the
 * cache. The key is never in a response: every body is {@link publicLastfm}
 * or a fixed sentence of ours.
 */

import { checkLastfm, publicLastfm, type LastfmConfig } from "../lastfm/settings.js";
import { SettingsError } from "../settings/model.js";
import type { ApiRequest, ApiResponse } from "./router.js";
import { fail, failed, offAndClearRoutes, type SourceDeps } from "./source-routes.js";

export const LASTFM_PREFIX = "/api/lastfm";

/** @throws {SettingsFileError} when the settings file cannot be used. */
export async function lastfmRoutes(req: ApiRequest, deps: SourceDeps): Promise<ApiResponse | undefined> {
  const store = deps.stores.lastfm;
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
      const { playcount } = await deps.registry.lastfmFor(config).check();
      store.write(config);
      return { status: 200, body: { ...publicLastfm(config), playcount } };
    } catch (error) {
      return failed(error);
    }
  }
  if (req.path === `${LASTFM_PREFIX}/check` && req.method === "POST") {
    const client = deps.registry.lastfm();
    if (client === undefined) return fail(409, "Last.fm is not turned on.", "not-on");
    try {
      const { username, playcount } = await client.check();
      return { status: 200, body: { username, playcount } };
    } catch (error) {
      return failed(error);
    }
  }
  return offAndClearRoutes(req, LASTFM_PREFIX, "lastfm", deps, publicLastfm(undefined)) ?? fail(404, "not found");
}
