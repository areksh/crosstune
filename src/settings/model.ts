/**
 * The settings: the never-list and what to do about it. Pure; the file they
 * live in is `src/cli/settings-store.ts`.
 */

import { isKeepStrategy, KEEP_STRATEGIES, type KeepStrategy } from "../features/deduplicate.js";
import {
  addToNever,
  EMPTY_NEVER,
  termKey,
  validateNeverTerm,
  type NeverKind,
  type NeverList,
} from "../features/never-list.js";
import {
  DISCOVERY_LIMITS,
  MAX_WINDOW_DAYS,
  SEED_CAPS,
  SUGGEST_COUNT,
  TRACKS_PER_ARTIST,
  type SeedCap,
} from "../features/tool-limits.js";
import { RELEASE_TYPES, type ReleaseType } from "../services/releases.js";
import { isServiceName, SERVICES, type ServiceName } from "../services/names.js";

/** What a person has saved as the answer to a question a tool would otherwise ask. */
export interface Defaults {
  /** Which copy of a duplicate to keep: [] = none saved, else one or two strategies of the Deduplicator. */
  keep: KeepStrategy[];
  publicPlaylists: boolean;
  /** A length to fit playlists to, in minutes (1..1440). */
  fitMinutes: number | null;
  service: ServiceName | null;
  /** Where a tool that needs similar artists gets them: "service" is the one the tool runs on. */
  similarFrom: SimilarFrom;
  /** Where suggest-songs gets similar songs. */
  suggestFrom: SuggestFrom;
  /** Top tracks per artist for a playlist from artists; null = the built-in count. */
  tracksPerArtist: number | null;
  /** How many songs suggest-songs looks for; null = the built-in count. */
  suggestCount: number | null;
  /** How many of the playlist's songs suggest-songs asks about; null = the built-in cap. */
  suggestSeeds: SeedCap | null;
  /** The window of new releases, in days; null = the built-in window. */
  newReleasesDays: number | null;
  /** The kinds of release new releases lists (never empty); null = the built-in kinds. */
  newReleasesInclude: ReleaseType[] | null;
  /** Artists a new discovery job picks each rotation; null = the built-in size. */
  discoveryArtists: number | null;
  /** Tracks a new discovery job takes per artist; null = the built-in size. */
  discoveryTracksPerArtist: number | null;
}

/** Saved defaults that are whole numbers in a range (`null` = the built-in value). */
export const NUMBER_DEFAULTS = {
  tracksPerArtist: { min: TRACKS_PER_ARTIST.min, max: TRACKS_PER_ARTIST.max },
  suggestCount: { min: SUGGEST_COUNT.min, max: SUGGEST_COUNT.max },
  newReleasesDays: { min: 1, max: MAX_WINDOW_DAYS },
  discoveryArtists: { min: DISCOVERY_LIMITS.artistsPerRotation.min, max: DISCOVERY_LIMITS.artistsPerRotation.max },
  discoveryTracksPerArtist: { min: DISCOVERY_LIMITS.tracksPerArtist.min, max: DISCOVERY_LIMITS.tracksPerArtist.max },
} as const;
export type NumberDefault = keyof typeof NUMBER_DEFAULTS;
const NUMBER_KEYS = Object.keys(NUMBER_DEFAULTS) as NumberDefault[];


export const SIMILAR_SOURCES = ["service", "qobuz", "tidal", "lastfm", "listenbrainz"] as const;
export type SimilarFrom = (typeof SIMILAR_SOURCES)[number];
/** How each named source reads in a sentence. */
export const SIMILAR_LABELS: Record<Exclude<SimilarFrom, "service">, string> = { qobuz: "Qobuz", tidal: "TIDAL", lastfm: "Last.fm", listenbrainz: "ListenBrainz" };
export function isSimilarFrom(value: unknown): value is SimilarFrom {
  return typeof value === "string" && (SIMILAR_SOURCES as readonly string[]).includes(value);
}

export const SUGGEST_SOURCES = ["lastfm", "listenbrainz"] as const;
export type SuggestFrom = (typeof SUGGEST_SOURCES)[number];
export function isSuggestFrom(value: unknown): value is SuggestFrom {
  return typeof value === "string" && (SUGGEST_SOURCES as readonly string[]).includes(value);
}

export const NO_DEFAULTS: Defaults = {
  keep: [],
  publicPlaylists: false,
  fitMinutes: null,
  service: null,
  similarFrom: "service",
  suggestFrom: "lastfm",
  tracksPerArtist: null,
  suggestCount: null,
  suggestSeeds: null,
  newReleasesDays: null,
  newReleasesInclude: null,
  discoveryArtists: null,
  discoveryTracksPerArtist: null,
};
export const MAX_FIT_MINUTES = 1440;

export interface Settings {
  never: NeverList;
  /** Offer to put an artist on the never-list when their songs are removed. */
  offerNeverAfterRemove: boolean;
  /** Whether managed playlists follow the never-list (a source may override). */
  neverInManaged: boolean;
  defaults: Defaults;
}

export const SETTINGS_VERSION = 1;
export const DEFAULT_SETTINGS: Settings = {
  never: EMPTY_NEVER,
  offerNeverAfterRemove: true,
  neverInManaged: false,
  defaults: NO_DEFAULTS,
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
const KEYS = ["never", "neverBase", "offerNeverAfterRemove", "neverInManaged", "defaults"] as const;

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
function freshSettings(): Settings {
  return { ...DEFAULT_SETTINGS, never: cloneNever(DEFAULT_SETTINGS.never), defaults: cloneDefaults(NO_DEFAULTS) };
}

/** A copy a caller may change. */
export function cloneDefaults(defaults: Defaults): Defaults {
  return {
    ...defaults,
    keep: [...defaults.keep],
    newReleasesInclude: defaults.newReleasesInclude === null ? null : [...defaults.newReleasesInclude],
  };
}

const KEEP_MESSAGE = `defaults.keep must be one or two of: ${KEEP_STRATEGIES.join(", ")}`;
const FIT_MESSAGE = `defaults.fitMinutes must be a whole number from 1 to ${MAX_FIT_MINUTES}, or null`;
const SERVICE_MESSAGE = `defaults.service must be one of: ${SERVICES.join(", ")}, or null`;
const SIMILAR_MESSAGE = `defaults.similarFrom must be one of: ${SIMILAR_SOURCES.join(", ")}`;
const SUGGEST_MESSAGE = `defaults.suggestFrom must be one of: ${SUGGEST_SOURCES.join(", ")}`;
const SEEDS_MESSAGE = `defaults.suggestSeeds must be one of: ${SEED_CAPS.join(", ")}, or null`;
const INCLUDE_MESSAGE = `defaults.newReleasesInclude must be a non-empty list of different kinds from: ${RELEASE_TYPES.join(", ")}, or null`;
const numberMessage = (key: NumberDefault): string =>
  `defaults.${key} must be a whole number from ${NUMBER_DEFAULTS[key].min} to ${NUMBER_DEFAULTS[key].max}, or null`;
const PUBLIC_MESSAGE = "defaults.publicPlaylists must be true or false";

const isKeep = (value: unknown): value is KeepStrategy[] =>
  Array.isArray(value) &&
  value.length <= 2 &&
  value.every(isKeepStrategy) &&
  new Set(value).size === value.length;
const isFit = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_FIT_MINUTES;

const isNumberDefault = (key: NumberDefault, value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= NUMBER_DEFAULTS[key].min && value <= NUMBER_DEFAULTS[key].max;
const isSeedCap = (value: unknown): value is SeedCap => SEED_CAPS.some((cap) => cap === value);
const isInclude = (value: unknown): value is ReleaseType[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((kind) => RELEASE_TYPES.some((known) => known === kind)) &&
  new Set(value).size === value.length;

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
  const settings = freshSettings();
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
      const kept = settings.never[kind];
      const have = new Set<string>();
      for (const term of list) {
        if (typeof term !== "string") {
          problems.push(`never.${kind}: ${JSON.stringify(term)} is not text`);
          continue;
        }
        const trimmed = term.trim();
        const key = termKey(kind, trimmed);
        if (trimmed.length > MAX_TERM_LENGTH) {
          problems.push(`never.${kind}: "${term.slice(0, 20)}..." is longer than ${MAX_TERM_LENGTH} characters`);
        } else if (trimmed.length === 0 || have.has(key)) {
          continue;
        } else if (kept.length >= MAX_NEVER_TERMS) {
          problems.push(`never.${kind}: "${term}" is over the limit of ${MAX_NEVER_TERMS} terms`);
        } else {
          try {
            validateNeverTerm(kind, trimmed);
            have.add(key);
            kept.push(trimmed);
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

  const storedDefaults = raw["defaults"];
  if (storedDefaults !== undefined && !isRecord(storedDefaults)) {
    problems.push("defaults must be an object");
  } else if (storedDefaults !== undefined) {
    const target = settings.defaults;
    const keep = storedDefaults["keep"];
    if (isKeep(keep)) {
      target.keep = [...keep];
    } else if (keep !== undefined) {
      problems.push(`defaults.keep: ${JSON.stringify(keep)} is not one or two different strategies of: ${KEEP_STRATEGIES.join(", ")}`);
    }
    const isPublic = storedDefaults["publicPlaylists"];
    if (typeof isPublic === "boolean") {
      target.publicPlaylists = isPublic;
    } else if (isPublic !== undefined) {
      problems.push("defaults.publicPlaylists must be true or false");
    }
    const fit = storedDefaults["fitMinutes"];
    if (isFit(fit)) {
      target.fitMinutes = fit;
    } else if (fit !== undefined && fit !== null) {
      problems.push(`defaults.fitMinutes: ${JSON.stringify(fit)} is not a whole number from 1 to ${MAX_FIT_MINUTES}`);
    }
    const service = storedDefaults["service"];
    if (isServiceName(service)) {
      target.service = service;
    } else if (service !== undefined && service !== null) {
      problems.push(`defaults.service: ${JSON.stringify(service)} is not one of: ${SERVICES.join(", ")}`);
    }
    const similarFrom = storedDefaults["similarFrom"];
    if (isSimilarFrom(similarFrom)) {
      target.similarFrom = similarFrom;
    } else if (similarFrom !== undefined) {
      problems.push(`defaults.similarFrom: ${JSON.stringify(similarFrom)} is not one of: ${SIMILAR_SOURCES.join(", ")}`);
    }
    const suggestFrom = storedDefaults["suggestFrom"];
    if (isSuggestFrom(suggestFrom)) {
      target.suggestFrom = suggestFrom;
    } else if (suggestFrom !== undefined) {
      problems.push(`defaults.suggestFrom: ${JSON.stringify(suggestFrom)} is not one of: ${SUGGEST_SOURCES.join(", ")}`);
    }
    for (const key of NUMBER_KEYS) {
      const value = storedDefaults[key];
      if (isNumberDefault(key, value)) {
        target[key] = value;
      } else if (value !== undefined && value !== null) {
        problems.push(`defaults.${key}: ${JSON.stringify(value)} is not a whole number from ${NUMBER_DEFAULTS[key].min} to ${NUMBER_DEFAULTS[key].max}`);
      }
    }
    const seeds = storedDefaults["suggestSeeds"];
    if (isSeedCap(seeds)) {
      target.suggestSeeds = seeds;
    } else if (seeds !== undefined && seeds !== null) {
      problems.push(`defaults.suggestSeeds: ${JSON.stringify(seeds)} is not one of: ${SEED_CAPS.join(", ")}`);
    }
    const include = storedDefaults["newReleasesInclude"];
    if (isInclude(include)) {
      target.newReleasesInclude = [...include];
    } else if (include !== undefined && include !== null) {
      problems.push(`defaults.newReleasesInclude: ${JSON.stringify(include)} is not a non-empty list of different kinds from: ${RELEASE_TYPES.join(", ")}`);
    }
  }
  return { settings, problems };
}

/**
 * Settings within the limits, each term one the list can hold: what every
 * write is checked against, however the change was made.
 *
 * @throws {SettingsError}
 */
export function checkSettings(settings: Settings): void {
  for (const kind of KINDS) {
    const terms = settings.never[kind];
    if (terms.length > MAX_NEVER_TERMS) {
      throw new SettingsError(`never.${kind} may hold at most ${MAX_NEVER_TERMS} terms`);
    }
    for (const term of terms) {
      if (term.trim().length > MAX_TERM_LENGTH) {
        throw new SettingsError(`a term in never.${kind} may be at most ${MAX_TERM_LENGTH} characters`);
      }
      try {
        validateNeverTerm(kind, term.trim());
      } catch (error) {
        throw new SettingsError(`never.${kind}: ${reason(error)}`, { cause: error });
      }
    }
  }
}

/**
 * The never-list after an edit made to `base` (the lists as they were read)
 * that came out as `edited`, applied to `current` (the lists as they are now),
 * so that what changed elsewhere meanwhile is kept. Per kind: the terms of
 * `base` not in `edited` go, those of `edited` not in `base` come in, and the
 * rest of `current` stays. The edited terms come first, in their order, then
 * any that were added elsewhere; when `base` is `current` the result is
 * `edited` itself.
 */
export function mergeNever(current: NeverList, base: NeverList, edited: NeverList): NeverList {
  const merged = cloneNever(EMPTY_NEVER);
  for (const kind of KINDS) {
    const key = (term: string): string => termKey(kind, term.trim());
    const inBase = new Set(base[kind].map(key));
    const inCurrent = new Set(current[kind].map(key));
    const inEdited = new Set<string>();
    for (const term of edited[kind]) {
      const k = key(term);
      // A term the page had all along that went elsewhere stays gone.
      if (inEdited.has(k) || (inBase.has(k) && !inCurrent.has(k))) {
        continue;
      }
      inEdited.add(k);
      merged[kind].push(term);
    }
    for (const term of current[kind]) {
      const k = key(term);
      if (!inBase.has(k) && !inEdited.has(k)) {
        inEdited.add(k);
        merged[kind].push(term);
      }
    }
  }
  return merged;
}

/** The lists `value` names (a list given for a kind is checked; others are absent). */
function neverLists(value: unknown, name: string): Partial<NeverList> {
  if (!isRecord(value)) {
    throw new SettingsError(`${name} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!(KINDS as readonly string[]).includes(key)) {
      throw new SettingsError(`unknown setting: ${name}.${key}`);
    }
  }
  const lists: Partial<NeverList> = {};
  for (const kind of KINDS) {
    const terms = value[kind];
    if (terms === undefined) {
      continue;
    }
    if (!Array.isArray(terms) || !terms.every((term) => typeof term === "string")) {
      throw new SettingsError(`${name}.${kind} must be a list of terms`);
    }
    if (terms.length > MAX_NEVER_TERMS) {
      throw new SettingsError(`${name}.${kind} may hold at most ${MAX_NEVER_TERMS} terms`);
    }
    if (terms.some((term: string) => term.trim().length > MAX_TERM_LENGTH)) {
      throw new SettingsError(`a term in ${name}.${kind} may be at most ${MAX_TERM_LENGTH} characters`);
    }
    lists[kind] = terms;
  }
  return lists;
}

/** `current` with the defaults `change` names replaced, strictly. */
function changeDefaults(current: Defaults, change: unknown): Defaults {
  if (!isRecord(change)) {
    throw new SettingsError("defaults must be an object");
  }
  const next = cloneDefaults(current);
  for (const [key, value] of Object.entries(change)) {
    if (value === undefined) {
      continue;
    }
    switch (key) {
      case "keep":
        if (!isKeep(value)) {
          throw new SettingsError(KEEP_MESSAGE);
        }
        next.keep = [...value];
        break;
      case "publicPlaylists":
        if (typeof value !== "boolean") {
          throw new SettingsError(PUBLIC_MESSAGE);
        }
        next.publicPlaylists = value;
        break;
      case "fitMinutes":
        if (value !== null && !isFit(value)) {
          throw new SettingsError(FIT_MESSAGE);
        }
        next.fitMinutes = value;
        break;
      case "service":
        if (value !== null && !isServiceName(value)) {
          throw new SettingsError(SERVICE_MESSAGE);
        }
        next.service = value;
        break;
      case "similarFrom":
        if (!isSimilarFrom(value)) {
          throw new SettingsError(SIMILAR_MESSAGE);
        }
        next.similarFrom = value;
        break;
      case "suggestFrom":
        if (!isSuggestFrom(value)) {
          throw new SettingsError(SUGGEST_MESSAGE);
        }
        next.suggestFrom = value;
        break;
      case "suggestSeeds":
        if (value !== null && !isSeedCap(value)) {
          throw new SettingsError(SEEDS_MESSAGE);
        }
        next.suggestSeeds = value;
        break;
      case "newReleasesInclude":
        if (value !== null && !isInclude(value)) {
          throw new SettingsError(INCLUDE_MESSAGE);
        }
        next.newReleasesInclude = value === null ? null : [...value];
        break;
      default: {
        const named = NUMBER_KEYS.find((name) => name === key);
        if (named === undefined) {
          throw new SettingsError(`unknown default: ${key}`);
        }
        if (value !== null && !isNumberDefault(named, value)) {
          throw new SettingsError(numberMessage(named));
        }
        next[named] = value;
      }
    }
  }
  return next;
}

/**
 * `current` with the keys of `change` replaced, strictly: anything wrong is
 * refused and nothing is applied. A `never` list given replaces that list,
 * unless `neverBase` gives the same kind as it was when the edit began: then
 * only the edit is applied, by {@link mergeNever}.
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
  const next: Settings = { ...current, never: cloneNever(current.never), defaults: cloneDefaults(current.defaults) };

  if (change["neverBase"] !== undefined && change["never"] === undefined) {
    throw new SettingsError("neverBase needs never");
  }
  if (change["never"] !== undefined) {
    const never = neverLists(change["never"], "never");
    const base = change["neverBase"] === undefined ? {} : neverLists(change["neverBase"], "neverBase");
    for (const kind of KINDS) {
      const terms = never[kind];
      if (terms === undefined) {
        continue;
      }
      let edited: NeverList;
      try {
        edited = addToNever(EMPTY_NEVER, kind, terms).never;
      } catch (error) {
        throw new SettingsError(`never.${kind}: ${reason(error)}`, { cause: error });
      }
      const from = base[kind];
      next.never[kind] =
        from === undefined
          ? edited[kind]
          : mergeNever(current.never, { ...EMPTY_NEVER, [kind]: from }, edited)[kind];
    }
  }

  if (change["defaults"] !== undefined) {
    next.defaults = changeDefaults(next.defaults, change["defaults"]);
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
   * Apply `change` to the settings the file holds now, and write the result,
   * which must pass {@link checkSettings}. If `change` throws, or the result
   * fails the check (a `SettingsError`), nothing is written and the error
   * propagates. Answers the settings written, and the problems of the read
   * they were made from: the bad values the write dropped from the file.
   */
  update(change: (settings: Settings) => Settings): SettingsRead;
  /**
   * One top-level key of the file that is not a setting (notifications keep
   * theirs in `notify`), as the raw value: `undefined` when absent. `update`
   * writes what `change` returns under the same lock and the same rules as
   * the settings' own `update`, and `undefined` removes the key; a file that
   * cannot be read is never written. Settings writes carry every section
   * through unchanged, and `read()` never includes one.
   *
   * @throws {Error} if `name` is one of the store's own keys.
   * @throws {SettingsFileError} from `read` and `update`, if the file cannot be used.
   */
  section(name: string): { read(): unknown; update(change: (raw: unknown) => unknown): void };
}
