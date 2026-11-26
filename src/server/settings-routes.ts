/**
 * The settings (`settings.json`): `GET /api/settings` reads them,
 * `PUT /api/settings` changes the parts it names, and `POST /api/settings/never`
 * adds artists to the never-list, by name or as `/patterns/`. An unusable file
 * is a `SettingsFileError`, which the router answers with 409. A write answers
 * the problems of the read it replaced: the bad values it dropped.
 */

import { addToNever, removedNotOnNever, removedTerms } from "../features/never-list.js";
import { compileArtistTerm } from "../features/track-filter.js";
import { changeSettings, SettingsError, type SettingsStore } from "../settings/model.js";
import type { ApiRequest, ApiResponse } from "./router.js";

export const SETTINGS_PREFIX = "/api/settings";
const NEVER_PATH = `${SETTINGS_PREFIX}/never`;

/** The most artists and patterns added at once, in all. */
const MAX_ENTRIES = 500;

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
      const { settings, problems } = store.update((current) => changeSettings(current, req.body));
      return { status: 200, body: { settings, problems } };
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

/** A list of text, or undefined when absent; null when it is something else. */
function textList(value: unknown): string[] | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : null;
}

/**
 * `{ artists?, patterns? }`: names go on as terms that match only them,
 * patterns as they are (each must be a valid `/pattern/`); what the list
 * already catches, or already holds, is skipped.
 */
function addArtists(body: unknown, store: SettingsStore): ApiResponse {
  const names = textList(isRecord(body) ? body["artists"] : undefined);
  const patterns = textList(isRecord(body) ? body["patterns"] : undefined);
  const total = (names?.length ?? 0) + (patterns?.length ?? 0);
  if (names === null || patterns === null || total === 0 || total > MAX_ENTRIES) {
    return bad(`artists and patterns must be lists of 1 to ${MAX_ENTRIES} entries in total`);
  }
  for (const pattern of patterns ?? []) {
    const trimmed = pattern.trim();
    if (trimmed.length < 2 || !trimmed.startsWith("/") || !trimmed.endsWith("/")) {
      return bad(`"${pattern}" is not a /pattern/`);
    }
    try {
      compileArtistTerm(trimmed);
    } catch (error) {
      return bad((error as Error).message);
    }
  }
  let added: string[] = [];
  try {
    const { settings, problems } = store.update((current) => {
      const removed = { names: names ?? [], patterns: (patterns ?? []).map((pattern) => pattern.trim()) };
      const result = addToNever(current.never, "artists", removedTerms(removedNotOnNever(current.never, removed)));
      added = result.added;
      return { ...current, never: result.never };
    });
    return { status: 200, body: { added, settings, problems } };
  } catch (error) {
    if (error instanceof SettingsError) {
      return bad(error.message);
    }
    throw error;
  }
}
