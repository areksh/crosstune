/**
 * MusicBrainz: no credentials, so `PUT /api/musicbrainz` only turns it on
 * (nothing is requested), `GET` reads whether it is on, `POST /check` makes
 * one known request, `/off` removes it and the cache, `/clear-cache` empties
 * the cache.
 */

import { publicMusicbrainz } from "../musicbrainz/settings.js";
import type { ApiRequest, ApiResponse } from "./router.js";
import { fail, failed, offAndClearRoutes, type SourceDeps } from "./source-routes.js";

export const MUSICBRAINZ_PREFIX = "/api/musicbrainz";

/** @throws {SettingsFileError} when the settings file cannot be used. */
export async function musicbrainzRoutes(req: ApiRequest, deps: SourceDeps): Promise<ApiResponse | undefined> {
  const store = deps.stores.musicbrainz;
  if (req.path === MUSICBRAINZ_PREFIX && req.method === "GET") {
    return { status: 200, body: publicMusicbrainz(store.read()) };
  }
  if (req.path === MUSICBRAINZ_PREFIX && req.method === "PUT") {
    store.write({});
    return { status: 200, body: publicMusicbrainz({}) };
  }
  if (req.path === `${MUSICBRAINZ_PREFIX}/check` && req.method === "POST") {
    const client = deps.registry.musicbrainz();
    if (client === undefined) return fail(409, "MusicBrainz is not turned on.", "not-on");
    try {
      await client.check();
      return { status: 200, body: { ok: true } };
    } catch (error) {
      return failed(error);
    }
  }
  return offAndClearRoutes(req, MUSICBRAINZ_PREFIX, "musicbrainz", deps, publicMusicbrainz(undefined)) ?? fail(404, "not found");
}
