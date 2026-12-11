/**
 * ListenBrainz: `GET /api/listenbrainz` reads the masked settings, `PUT`
 * saves an optional User Token (checked with ListenBrainz first; without one
 * nothing is requested), `POST /check` checks what is saved, `/off` removes
 * it and the cache, `/clear-cache` empties the cache. The token is never in a
 * response: every body is {@link publicListenbrainz} or a fixed sentence.
 */

import { checkListenbrainz, publicListenbrainz, type ListenbrainzConfig } from "../listenbrainz/settings.js";
import { SettingsError } from "../settings/model.js";
import type { ApiRequest, ApiResponse } from "./router.js";
import { fail, failed, offAndClearRoutes, type SourceDeps } from "./source-routes.js";

export const LISTENBRAINZ_PREFIX = "/api/listenbrainz";

/** @throws {SettingsFileError} when the settings file cannot be used. */
export async function listenbrainzRoutes(req: ApiRequest, deps: SourceDeps): Promise<ApiResponse | undefined> {
  const store = deps.stores.listenbrainz;
  if (req.path === LISTENBRAINZ_PREFIX && req.method === "GET") {
    return { status: 200, body: publicListenbrainz(store.read()) };
  }
  if (req.path === LISTENBRAINZ_PREFIX && req.method === "PUT") {
    let config: ListenbrainzConfig;
    try {
      // The user name is ListenBrainz's to give, never the page's: only the token is taken.
      const body = req.body;
      const record = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
      config = checkListenbrainz(record === undefined ? body : record["token"] === undefined ? {} : { token: record["token"] });
    } catch (error) {
      if (error instanceof SettingsError) return fail(400, error.message);
      throw error;
    }
    try {
      if (config.token !== undefined) {
        const { user } = await deps.registry.listenbrainzFor(config).check();
        config = { token: config.token, ...(user !== undefined && { user }) };
      }
      if (config.token === undefined) {
        // No token in the request: a stored one stays (as `settings listenbrainz on` keeps it).
        const stored = store.read();
        if (stored !== undefined) return { status: 200, body: publicListenbrainz(stored) };
      }
      store.write(config);
      return { status: 200, body: publicListenbrainz(config) };
    } catch (error) {
      return failed(error);
    }
  }
  if (req.path === `${LISTENBRAINZ_PREFIX}/check` && req.method === "POST") {
    const client = deps.registry.listenbrainz();
    if (client === undefined) return fail(409, "ListenBrainz is not turned on.", "not-on");
    try {
      const { user } = await client.check();
      return { status: 200, body: { ...(user !== undefined && { user }) } };
    } catch (error) {
      return failed(error);
    }
  }
  return offAndClearRoutes(req, LISTENBRAINZ_PREFIX, "listenbrainz", deps, publicListenbrainz(undefined)) ?? fail(404, "not found");
}
