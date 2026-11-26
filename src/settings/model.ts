/**
 * The settings: the never-list and what to do about it. Pure; the file they
 * live in is `src/cli/settings-store.ts`.
 */

import { addToNever, EMPTY_NEVER, type NeverKind, type NeverList } from "../features/never-list.js";

export interface Settings {
  never: NeverList;
  /** Offer to put an artist on the never-list when their songs are removed. */
  offerNeverAfterRemove: boolean;
  /** Whether managed playlists follow the never-list (a source may override). */
  neverInManaged: boolean;
}

export const SETTINGS_VERSION = 1;
export const DEFAULT_SETTINGS: Settings = {
  never: EMPTY_NEVER,
  offerNeverAfterRemove: true,
  neverInManaged: false,
};
/** Per kind. */
export const MAX_NEVER_TERMS = 2000;
export const MAX_TERM_LENGTH = 200;

/** A value that is not acceptable. */
export class SettingsError extends Error {}

/** The file cannot be used at all. */
export class SettingsFileError extends Error {}

export interface SettingsRead {
  settings: Settings;
  problems: string[];
}

const KINDS: readonly NeverKind[] = ["artists", "tracks", "albums"];
const KEYS = ["never", "offerNeverAfterRemove", "neverInManaged"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A copy a caller may change. */
export function cloneNever(never: NeverList): NeverList {
  return { artists: [...never.artists], tracks: [...never.tracks], albums: [...never.albums] };
}

/** The settings a file with nothing in it means: fresh lists each time. */
function defaults(): Settings {
  return { ...DEFAULT_SETTINGS, never: cloneNever(DEFAULT_SETTINGS.never) };
}

/**
 * Settings from a file's content, leniently: a bad value is dropped and
 * reported, everything else is kept.
 *
 * @throws {SettingsFileError} if the content is not a settings object, or is
 *   from a newer version.
 */
export function readSettings(raw: unknown): SettingsRead {
  if (!isRecord(raw)) {
    throw new SettingsFileError("not a settings object");
  }
  const version = raw["version"];
  if (typeof version === "number" && version > SETTINGS_VERSION) {
    throw new SettingsFileError(`from a newer version of crosstune (settings version ${version})`);
  }
  const settings = defaults();
  const problems: string[] = [];

  const stored = raw["never"];
  if (stored !== undefined && !isRecord(stored)) {
    problems.push("never must be an object");
  } else if (stored !== undefined) {
    for (const kind of KINDS) {
      const list = stored[kind];
      if (list === undefined) {
        continue;
      }
      if (!Array.isArray(list)) {
        problems.push(`never.${kind} must be a list of terms`);
        continue;
      }
      for (const term of list) {
        if (typeof term !== "string") {
          problems.push(`never.${kind}: ${JSON.stringify(term)} is not text`);
        } else if (term.trim().length > MAX_TERM_LENGTH) {
          problems.push(`never.${kind}: "${term.slice(0, 20)}..." is longer than ${MAX_TERM_LENGTH} characters`);
        } else if (settings.never[kind].length >= MAX_NEVER_TERMS) {
          problems.push(`never.${kind}: "${term}" is over the limit of ${MAX_NEVER_TERMS} terms`);
        } else {
          try {
            settings.never = addToNever(settings.never, kind, [term]).never;
          } catch (error) {
            problems.push(`never.${kind}: "${term}" ${reason(error)}`);
          }
        }
      }
    }
  }

  for (const key of ["offerNeverAfterRemove", "neverInManaged"] as const) {
    const value = raw[key];
    if (typeof value === "boolean") {
      settings[key] = value;
    } else if (value !== undefined) {
      problems.push(`${key} must be true or false`);
    }
  }
  return { settings, problems };
}

/**
 * `current` with the keys of `change` replaced (a `never` list given replaces
 * that list), strictly: anything wrong is refused and nothing is applied.
 *
 * @throws {SettingsError}
 */
export function changeSettings(current: Settings, change: unknown): Settings {
  if (!isRecord(change)) {
    throw new SettingsError("settings must be an object");
  }
  for (const key of Object.keys(change)) {
    if (!(KEYS as readonly string[]).includes(key)) {
      throw new SettingsError(`unknown setting: ${key}`);
    }
  }
  const next: Settings = { ...current, never: cloneNever(current.never) };

  const never = change["never"];
  if (never !== undefined) {
    if (!isRecord(never)) {
      throw new SettingsError("never must be an object");
    }
    for (const key of Object.keys(never)) {
      if (!(KINDS as readonly string[]).includes(key)) {
        throw new SettingsError(`unknown setting: never.${key}`);
      }
    }
    for (const kind of KINDS) {
      const terms = never[kind];
      if (terms === undefined) {
        continue;
      }
      if (!Array.isArray(terms) || !terms.every((term) => typeof term === "string")) {
        throw new SettingsError(`never.${kind} must be a list of terms`);
      }
      if (terms.length > MAX_NEVER_TERMS) {
        throw new SettingsError(`never.${kind} may hold at most ${MAX_NEVER_TERMS} terms`);
      }
      if (terms.some((term: string) => term.trim().length > MAX_TERM_LENGTH)) {
        throw new SettingsError(`a term in never.${kind} may be at most ${MAX_TERM_LENGTH} characters`);
      }
      try {
        next.never = addToNever({ ...next.never, [kind]: [] }, kind, terms).never;
      } catch (error) {
        throw new SettingsError(`never.${kind}: ${reason(error)}`, { cause: error });
      }
    }
  }

  for (const key of ["offerNeverAfterRemove", "neverInManaged"] as const) {
    const value = change[key];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== "boolean") {
      throw new SettingsError(`${key} must be true or false`);
    }
    next[key] = value;
  }
  return next;
}

export interface SettingsStore {
  /** @throws {SettingsFileError} if the file cannot be used. */
  read(): SettingsRead;
  /**
   * Apply `change` to the settings the file holds now, and write the result.
   * If `change` throws, nothing is written and the error propagates.
   */
  update(change: (settings: Settings) => Settings): Settings;
}
