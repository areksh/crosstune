/** The never-list filter every tool's request parses, shared by the route modules. */

import { neverSpec, type NeverList } from "../features/never-list.js";
import type { SettingsStore } from "../settings/model.js";
import { compileTrackFilter, NO_FILTER, parseDiscList, withStanding, type TrackFilter } from "../features/track-filter.js";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Parse the optional `filter` of a playlist request:
 * `{ excludeTracks?: string[], excludeAlbums?: string[], excludeArtists?: string[],
 * discs?: string, ignoreNever?: boolean }`,
 * where `discs` is a list as the user typed it ("1", "1,3-4"). Absent means no
 * filter; an invalid regex term or disc list is a 400 naming the problem.
 */
export function parseFilterInput(raw: unknown, never: NeverSource): Parsed<TrackFilter> {
  const own = parseOwnFilter(raw);
  if (!own.ok || (isRecord(raw) && raw["ignoreNever"] === true)) {
    return own;
  }
  // Read only now: a request that ignores the list does not need the file.
  const list = never();
  return list === undefined ? own : { ok: true, value: withStanding(own.value, neverSpec(list)) };
}

/**
 * The never-list, read when called (settings.json may be unreadable: a
 * SettingsFileError, answered 409); undefined without a settings store.
 */
export type NeverSource = () => NeverList | undefined;

export const NO_NEVER: NeverSource = () => undefined;

export function neverOf(deps: { settings?: SettingsStore }): NeverSource {
  return () => deps.settings?.read().settings.never;
}

function parseOwnFilter(raw: unknown): Parsed<TrackFilter> {
  if (raw === undefined) {
    return { ok: true, value: NO_FILTER };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: "filter must be an object" };
  }
  const ignoreNever = raw["ignoreNever"];
  if (ignoreNever !== undefined && typeof ignoreNever !== "boolean") {
    return { ok: false, error: "filter.ignoreNever must be true or false" };
  }
  const terms = (key: string): string[] | undefined => {
    const value = raw[key];
    if (value === undefined) {
      return [];
    }
    return Array.isArray(value) && value.every((term) => typeof term === "string")
      ? value
      : undefined;
  };
  const excludeTracks = terms("excludeTracks");
  const excludeAlbums = terms("excludeAlbums");
  const excludeArtists = terms("excludeArtists");
  if (excludeTracks === undefined || excludeAlbums === undefined || excludeArtists === undefined) {
    return {
      ok: false,
      error:
        "filter.excludeTracks, filter.excludeAlbums and filter.excludeArtists must be arrays of strings",
    };
  }
  const discs = raw["discs"];
  if (discs !== undefined && typeof discs !== "string") {
    return { ok: false, error: 'filter.discs must be a string such as "1" or "1,3-4"' };
  }
  try {
    return {
      ok: true,
      value: compileTrackFilter({
        excludeTracks,
        excludeAlbums,
        excludeArtists,
        discs: parseDiscList(discs ?? ""),
      }),
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
