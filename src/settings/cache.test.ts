import { describe, expect, it } from "vitest";

import {
  applyCacheChange,
  CACHE_DEFAULT_DAYS,
  CACHE_KINDS,
  CACHE_LABELS,
  CacheSettingsError,
  keptMs,
  readCacheSettings,
  sourceKeptFor,
  toStored,
} from "./cache.js";

const DEFAULTS = readCacheSettings(undefined);

describe("cache settings", () => {
  it("default to the agreed times", () => {
    expect(CACHE_KINDS).toEqual([
      "track", "isrc", "isrcMiss", "album", "artist", "topTracks", "releases", "similar", "search", "sources", "sourcesUnknown",
    ]);
    expect(CACHE_DEFAULT_DAYS).toEqual({
      track: 30, isrc: 30, isrcMiss: 1, album: 30, artist: 7, topTracks: 1, releases: 1, similar: 7, search: 1, sources: 30, sourcesUnknown: 7,
    });
    expect(DEFAULTS).toEqual({ days: CACHE_DEFAULT_DAYS, playlists: true, maxMegabytes: 200 });
    expect(Object.keys(CACHE_LABELS)).toEqual(CACHE_KINDS);
  });

  it("read what is stored, and fall back for anything unusable", () => {
    expect(readCacheSettings({ days: { track: 7, album: -1, nope: 3 }, playlists: false, maxMegabytes: "x" })).toEqual({
      days: { ...CACHE_DEFAULT_DAYS, track: 7 },
      playlists: false,
      maxMegabytes: 200,
    });
  });

  it("store only what differs from the defaults", () => {
    expect(toStored(DEFAULTS)).toBeUndefined();
    const changed = applyCacheChange(DEFAULTS, { days: { track: 7 }, maxMegabytes: 500 });
    expect(toStored(changed)).toEqual({ days: { track: 7 }, maxMegabytes: 500 });
    expect(readCacheSettings(toStored(changed))).toEqual(changed);
  });

  it("refuse days that are not whole, from 0 to 365", () => {
    expect(() => applyCacheChange(DEFAULTS, { days: { track: 1.5 } })).toThrow(new CacheSettingsError("Song details: whole days from 0 to 365"));
    expect(() => applyCacheChange(DEFAULTS, { days: { track: 366 } })).toThrow(CacheSettingsError);
    expect(() => applyCacheChange(DEFAULTS, { days: { nope: 1 } })).toThrow("Unknown cache kind: nope");
    expect(() => applyCacheChange(DEFAULTS, { maxMegabytes: 5 })).toThrow("Size limit: whole megabytes from 10 to 10000");
    expect(() => applyCacheChange(DEFAULTS, { playlists: "yes" })).toThrow(CacheSettingsError);
  });

  it("give each kind's time in ms, 0 when off", () => {
    expect(keptMs(DEFAULTS, "topTracks")).toBe(86_400_000);
    expect(keptMs(applyCacheChange(DEFAULTS, { days: { search: 0 } }), "search")).toBe(0);
  });
});

describe("sourceKeptFor", () => {
  it("keeps the fact sources' answers for their time, and not-known ones for theirs", () => {
    const settings = applyCacheChange(DEFAULTS, { days: { sources: 2, sourcesUnknown: 0 } });
    expect(sourceKeptFor(settings)("k", { a: 1 })).toBe(2 * 86_400_000);
    expect(sourceKeptFor(settings)("k", null)).toBe(0);
  });
});
