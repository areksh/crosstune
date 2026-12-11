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
