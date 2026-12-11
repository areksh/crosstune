/** The cache settings on disk: the `cache` section of settings.json. */

import { applyCacheChange, readCacheSettings, toStored, type CacheSettings } from "../settings/cache.js";
import { fileSettings } from "./settings-store.js";

export interface CacheSettingsStore {
  read(): CacheSettings;
  /** @throws {CacheSettingsError} for a change that cannot be taken; nothing is written then. */
  update(change: unknown): CacheSettings;
}

export function fileCacheSettings(dir?: string): CacheSettingsStore {
  const section = fileSettings(dir).section("cache");
  return {
    read: () => readCacheSettings(section.read()),
    update: (change) => {
      let next: CacheSettings | undefined;
      section.update((raw) => {
        next = applyCacheChange(readCacheSettings(raw), change);
        return toStored(next);
      });
      return next ?? readCacheSettings(section.read());
    },
  };
}

const READ_EVERY_MS = 5_000;

/**
 * The cache settings for every lookup: read again at most every few seconds
 * (a change on the Settings page applies within them), and the defaults when
 * the file cannot be read -- a cache never breaks a run.
 */
export function cacheSettingsReader(dir?: string, now: () => number = Date.now): () => CacheSettings {
  let last: { at: number; settings: CacheSettings } | undefined;
  return () => {
    const t = now();
    if (last === undefined || t - last.at > READ_EVERY_MS) {
      let settings: CacheSettings;
      try {
        settings = fileCacheSettings(dir).read();
      } catch {
        settings = readCacheSettings(undefined);
      }
      last = { at: t, settings };
    }
    return last.settings;
  };
}
