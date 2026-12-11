/**
 * Last.fm on disk: the username and API key in `settings.json` under
 * `lastfm`, and the cache of answers in the cache folder (disposable, so not
 * in backups). One limiter and one cache serve the whole process.
 */

import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createSourceCache, type CacheFiles } from "../sources/cache.js";
import { createLastfmClient, type LastfmClient } from "../lastfm/client.js";
import { createLimiter, LASTFM_PER_SECOND } from "../sources/limiter.js";
import { readLastfm, type LastfmConfig } from "../lastfm/settings.js";
import { cacheDir } from "./config-dir.js";
import { fileSettings } from "./settings-store.js";

export interface LastfmStore {
  read(): LastfmConfig | undefined;
  /** `undefined` removes the section. */
  write(config: LastfmConfig | undefined): void;
}

export function fileLastfm(dir?: string): LastfmStore {
  const section = fileSettings(dir).section("lastfm");
  return {
    read: () => readLastfm(section.read()).config,
    write: (config) => section.update(() => (config === undefined ? undefined : { username: config.username, apiKey: config.apiKey })),
  };
}

/**
 * The cache's shards as files under `<cache folder>/lastfm`, each written by
 * temporary file and rename; a shard's stamp is its file's inode, modification time
 * in nanoseconds and size, which every such write changes.
 */
export function fileCacheFiles(dir: string = join(cacheDir(), "lastfm")): CacheFiles {
  const pathOf = (shard: string): string => join(dir, `${shard}.json`);
  return {
    read: (shard) => {
      try {
        return readFileSync(pathOf(shard), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    stamp: (shard) => {
      const stat = statSync(pathOf(shard), { bigint: true, throwIfNoEntry: false });
      return stat === undefined ? undefined : `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
    },
    write: (shard, text) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const temporary = `${pathOf(shard)}.${process.pid}.tmp`;
      writeFileSync(temporary, text, { mode: 0o600 });
      renameSync(temporary, pathOf(shard));
    },
    removeAll: () => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) {
        rmSync(join(dir, name), { force: true });
      }
    },
  };
}

/** The limiter and the cache every client of this process shares. */
let shared: { limiter: ReturnType<typeof createLimiter>; cache: ReturnType<typeof createSourceCache> } | undefined;

function sharedParts(): NonNullable<typeof shared> {
  shared ??= { limiter: createLimiter(LASTFM_PER_SECOND), cache: createSourceCache(fileCacheFiles()) };
  return shared;
}

/** The process's one cache (for clearing it). */
export function lastfmCache(): ReturnType<typeof createSourceCache> {
  return sharedParts().cache;
}

/** A client for a pair not yet saved (to check it), on the process's limiter and cache. */
export function lastfmClientFor(config: LastfmConfig, fetchImpl: typeof fetch = fetch): LastfmClient {
  const { limiter, cache } = sharedParts();
  return createLastfmClient({ apiKey: config.apiKey, username: config.username, fetch: fetchImpl, limiter, cache });
}

/**
 * A function giving the client for what the store holds now: none when Last.fm
 * is off. It re-reads the store on each call and builds a new client only when
 * the config changed; limiter and cache are the process's, never rebuilt.
 */
export function lastfmClientFrom(store: LastfmStore, fetchImpl: typeof fetch = fetch): () => LastfmClient | undefined {
  let built: { username: string; apiKey: string; client: LastfmClient } | undefined;
  return () => {
    const config = store.read();
    if (config === undefined) {
      built = undefined;
      return undefined;
    }
    if (built === undefined || built.username !== config.username || built.apiKey !== config.apiKey) {
      built = { ...config, client: lastfmClientFor(config, fetchImpl) };
    }
    return built.client;
  };
}
