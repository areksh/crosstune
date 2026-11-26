/**
 * The settings (`settings.json`): `GET /api/settings` reads them,
 * `PUT /api/settings` changes the parts it names, and `POST /api/settings/never`
 * adds artists, by name, to the never-list. An unusable file is a
 * `SettingsFileError`, which the router answers with 409.
 */

import { addToNever, artistTerm, artistsNotOnNever } from "../features/never-list.js";
import { changeSettings, SettingsError, type SettingsStore } from "../settings/model.js";
import type { ApiRequest, ApiResponse } from "./router.js";

export const SETTINGS_PREFIX = "/api/settings";
const NEVER_PATH = `${SETTINGS_PREFIX}/never`;

/** The most artists added at once. */
const MAX_NAMES = 500;

const bad = (error: string): ApiResponse => ({ status: 400, body: { error } });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @throws {SettingsFileError} when the file cannot be used. */
export async function settingsRoutes(req: ApiRequest, store: SettingsStore): Promise<ApiResponse> {
  if (req.path === SETTINGS_PREFIX && req.method === "GET") {
    return { status: 200, body: store.read() };
  }
  if (req.path === SETTINGS_PREFIX && req.method === "PUT") {
    try {
      const settings = store.update((current) => changeSettings(current, req.body));
      return { status: 200, body: { settings, problems: [] } };
    } catch (error) {
      if (error instanceof SettingsError) {
        return bad(error.message);
      }
      throw error;
    }
  }
  if (req.path === NEVER_PATH && req.method === "POST") {
    return addArtists(req.body, store);
  }
  return { status: 404, body: { error: "not found" } };
}

function addArtists(body: unknown, store: SettingsStore): ApiResponse {
  const names = isRecord(body) ? body["artists"] : undefined;
  if (
    !Array.isArray(names) ||
    names.length === 0 ||
    names.length > MAX_NAMES ||
    !names.every((name) => typeof name === "string")
  ) {
    return bad(`artists must be a list of 1 to ${MAX_NAMES} names`);
  }
  let added: string[] = [];
  try {
    const settings = store.update((current) => {
      const terms = artistsNotOnNever(current.never, names as string[]).map(artistTerm);
      const result = addToNever(current.never, "artists", terms);
      added = result.added;
      return { ...current, never: result.never };
    });
    return { status: 200, body: { added, settings } };
  } catch (error) {
    if (error instanceof SettingsError) {
      return bad(error.message);
    }
    throw error;
  }
}
