/**
 * How long each kind of answer is kept in the cache (ADR-0023): whole days,
 * 0 for off. Only what differs from the defaults is stored, in the `cache`
 * section of settings.json; anything unusable there reads as the default.
 */

export const CACHE_KINDS = [
  "track",
  "isrc",
  "isrcMiss",
  "album",
  "artist",
  "topTracks",
  "releases",
  "similar",
  "search",
  "sources",
  "sourcesUnknown",
] as const;
export type CacheKind = (typeof CACHE_KINDS)[number];

export const CACHE_LABELS: Record<CacheKind, string> = {
  track: "Song details",
  isrc: "Songs found by ISRC",
  isrcMiss: "ISRCs with no song",
  album: "Albums",
  artist: "Artists",
  topTracks: "Artists' top songs",
  releases: "Artists' releases",
  similar: "Similar artists",
  search: "Searches",
  sources: "Last.fm, ListenBrainz and MusicBrainz answers",
  sourcesUnknown: "Their \"not known\" answers",
};

export const CACHE_DEFAULT_DAYS: Record<CacheKind, number> = {
  track: 30,
  isrc: 30,
  isrcMiss: 1,
  album: 30,
  artist: 7,
  topTracks: 1,
  releases: 1,
  similar: 7,
  search: 1,
  sources: 30,
  sourcesUnknown: 7,
};

export const DEFAULT_MAX_MEGABYTES = 200;
const MAX_DAYS = 365;
const MEGABYTES = { min: 10, max: 10_000 };
const DAY_MS = 86_400_000;

export interface CacheSettings {
  days: Record<CacheKind, number>;
  /** Whether a playlist's songs are kept while the service says it is unchanged. */
  playlists: boolean;
  maxMegabytes: number;
}

export class CacheSettingsError extends Error {
  override name = "CacheSettingsError";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isKind = (name: string): name is CacheKind => (CACHE_KINDS as readonly string[]).includes(name);
const wholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

export function readCacheSettings(raw: unknown): CacheSettings {
  const stored = isRecord(raw) ? raw : {};
  const days = { ...CACHE_DEFAULT_DAYS };
  if (isRecord(stored["days"])) {
    for (const [name, value] of Object.entries(stored["days"])) {
      if (isKind(name) && wholeIn(value, 0, MAX_DAYS)) {
        days[name] = value;
      }
    }
  }
  return {
    days,
    playlists: typeof stored["playlists"] === "boolean" ? stored["playlists"] : true,
    maxMegabytes: wholeIn(stored["maxMegabytes"], MEGABYTES.min, MEGABYTES.max) ? stored["maxMegabytes"] : DEFAULT_MAX_MEGABYTES,
  };
}

/**
 * `current` with `change` applied (any of `days`, `playlists`, `maxMegabytes`).
 * @throws {CacheSettingsError} naming the field that cannot be taken.
 */
export function applyCacheChange(current: CacheSettings, change: unknown): CacheSettings {
  if (!isRecord(change)) {
    throw new CacheSettingsError("Give the cache settings to change");
  }
  const next: CacheSettings = { ...current, days: { ...current.days } };
  if (change["days"] !== undefined) {
    if (!isRecord(change["days"])) {
      throw new CacheSettingsError("days: give each kind's number of days");
    }
    for (const [name, value] of Object.entries(change["days"])) {
      if (!isKind(name)) {
        throw new CacheSettingsError(`Unknown cache kind: ${name}`);
      }
      if (!wholeIn(value, 0, MAX_DAYS)) {
        throw new CacheSettingsError(`${CACHE_LABELS[name]}: whole days from 0 to ${MAX_DAYS}`);
      }
      next.days[name] = value;
    }
  }
  if (change["playlists"] !== undefined) {
    if (typeof change["playlists"] !== "boolean") {
      throw new CacheSettingsError("Playlists: on or off");
    }
    next.playlists = change["playlists"];
  }
  if (change["maxMegabytes"] !== undefined) {
    if (!wholeIn(change["maxMegabytes"], MEGABYTES.min, MEGABYTES.max)) {
      throw new CacheSettingsError(`Size limit: whole megabytes from ${MEGABYTES.min} to ${MEGABYTES.max}`);
    }
    next.maxMegabytes = change["maxMegabytes"];
  }
  return next;
}

/** What goes in settings.json: only what differs from the defaults; undefined when nothing does. */
export function toStored(settings: CacheSettings): Record<string, unknown> | undefined {
  const days = Object.fromEntries(CACHE_KINDS.filter((kind) => settings.days[kind] !== CACHE_DEFAULT_DAYS[kind]).map((kind) => [kind, settings.days[kind]]));
  const stored = {
    ...(Object.keys(days).length > 0 && { days }),
    ...(!settings.playlists && { playlists: false }),
    ...(settings.maxMegabytes !== DEFAULT_MAX_MEGABYTES && { maxMegabytes: settings.maxMegabytes }),
  };
  return Object.keys(stored).length > 0 ? stored : undefined;
}

/** How long an entry of `kind` is good for, in ms; 0 when that kind is off. */
export function keptMs(settings: CacheSettings, kind: CacheKind): number {
  return settings.days[kind] * DAY_MS;
}

/** How long a fact source's answer is kept: Last.fm, ListenBrainz and MusicBrainz (null: "not known"). */
export function sourceKeptFor(settings: CacheSettings): (key: string, value: unknown) => number {
  return (_key, value) => keptMs(settings, value === null ? "sourcesUnknown" : "sources");
}
