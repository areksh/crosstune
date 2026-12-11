/**
 * The fact sources on disk and in the process: each one's section in
 * `settings.json` (`lastfm`, `listenbrainz`, `musicbrainz`), its cache of
 * answers in the cache folder (disposable, so not in backups), and the registry
 * that hands out their clients, one limiter and one cache per source.
 */

import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, type Dirent } from "node:fs";
import { join } from "node:path";

import { createLastfmClient, type LastfmClient } from "../lastfm/client.js";
import { readLastfm, type LastfmConfig } from "../lastfm/settings.js";
import { createListenbrainzClient, type ListenbrainzClient } from "../listenbrainz/client.js";
import { readListenbrainz, type ListenbrainzConfig } from "../listenbrainz/settings.js";
import { createMusicbrainzClient, type MusicbrainzClient } from "../musicbrainz/client.js";
import { readMusicbrainz, type MusicbrainzConfig } from "../musicbrainz/settings.js";
import type { SuggestFrom } from "../settings/model.js";
import { createSourceCache, type CacheFiles, type SourceCache } from "../sources/cache.js";
import { pruneCache } from "../sources/cache-prune.js";
import { sourceKeptFor, type CacheSettings } from "../settings/cache.js";
import { cacheSettingsReader } from "./cache-store.js";
import type { SimilarArtists, SimilarSongs } from "../sources/capabilities.js";
import { createLimiter, LASTFM_PER_SECOND, type Limiter, type LimiterClock } from "../sources/limiter.js";
import type { FactSourceName } from "../sources/names.js";
import { cacheDir } from "./config-dir.js";
import { withLockSync } from "./file-lock.js";
import { fileSettings } from "./settings-store.js";

export interface SectionStore<C> {
  read(): C | undefined;
  /** `undefined` removes the section. */
  write(config: C | undefined): void;
}

export function fileLastfm(dir?: string): SectionStore<LastfmConfig> {
  const section = fileSettings(dir).section("lastfm");
  return {
    read: () => readLastfm(section.read()).config,
    write: (config) => section.update(() => (config === undefined ? undefined : { username: config.username, apiKey: config.apiKey })),
  };
}

export function fileListenbrainz(dir?: string): SectionStore<ListenbrainzConfig> {
  const section = fileSettings(dir).section("listenbrainz");
  return {
    read: () => readListenbrainz(section.read()).config,
    write: (config) =>
      section.update(() =>
        config === undefined ? undefined : { ...(config.token !== undefined && { token: config.token }), ...(config.user !== undefined && { user: config.user }) },
      ),
  };
}

export function fileMusicbrainz(dir?: string): SectionStore<MusicbrainzConfig> {
  const section = fileSettings(dir).section("musicbrainz");
  return {
    read: () => readMusicbrainz(section.read()).config,
    write: (config) => section.update(() => (config === undefined ? undefined : {})),
  };
}

/**
 * The cache's shards as files under `<root>/<source>` (the cache folder by default), each written by
 * temporary file and rename; a shard's stamp is its file's inode, modification time
 * in nanoseconds and size, which every such write changes.
 */
export function fileCacheFiles(source: FactSourceName, root: string = cacheDir()): CacheFiles {
  return folderCacheFiles(join(root, source));
}

/**
 * A cache's shards as files in `dir`, each written by temporary file and
 * rename under a lock beside it (a read-merge-write by the server and a
 * command at once must not lose either's entries).
 */
export function folderCacheFiles(dir: string): CacheFiles {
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
    lock: (shard, fn) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      return withLockSync(`${pathOf(shard)}.lock`, fn, { waitMs: 1_000 });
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

/** Every file under `root`, with its size and when it was last written. */
function cacheFilesUnder(root: string): Array<{ path: string; size: number; usedAt: number }> {
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      return cacheFilesUnder(path);
    }
    const stat = statSync(path, { throwIfNoEntry: false });
    return stat === undefined || !stat.isFile() ? [] : [{ path, size: stat.size, usedAt: stat.mtimeMs }];
  });
}

/** How many bytes the cache folder holds. */
export function cacheFolderSize(root: string = cacheDir()): number {
  return cacheFilesUnder(root).reduce((sum, file) => sum + file.size, 0);
}

/** Brings the cache folder under `maxBytes`, the least recently used files first; never throws. */
export function pruneCacheFolder(root: string, maxBytes: number): void {
  for (const path of pruneCache(cacheFilesUnder(root), maxBytes)) {
    try {
      rmSync(path, { force: true });
    } catch {
      // Left for the next prune.
    }
  }
}

export interface SourceRegistry {
  lastfm(): LastfmClient | undefined;
  listenbrainz(): ListenbrainzClient | undefined;
  musicbrainz(): MusicbrainzClient | undefined;
  similarSongs(name: SuggestFrom): SimilarSongs | undefined;
  similarArtists(name: "lastfm" | "listenbrainz"): SimilarArtists | undefined;
  /** For checking a config before it is saved. */
  lastfmFor(config: LastfmConfig): LastfmClient;
  listenbrainzFor(config: ListenbrainzConfig): ListenbrainzClient;
  clearCache(name: FactSourceName): void;
}

export interface SourceRegistryOptions {
  dir?: string;
  cacheRoot?: string;
  fetch?: typeof fetch;
  /** For tests: the limiters' clock and the clients' retry sleep. */
  clock?: LimiterClock;
  sleep?: (ms: number) => Promise<void>;
  /** How long answers are kept; by default read from settings.json every few seconds. */
  cacheSettings?: () => CacheSettings;
}

/**
 * One limiter and one cache per source, made once; each getter re-reads its
 * section and builds a new client only when the config changed. ListenBrainz's
 * name lookups go through a MusicBrainz client on MusicBrainz's limiter (so the
 * process stays at one request a second there) and ListenBrainz's own cache,
 * whether or not MusicBrainz is turned on.
 */
export function sourceRegistry(o: SourceRegistryOptions = {}): SourceRegistry {
  const fetchImpl = o.fetch ?? fetch;
  const timing = o.sleep ? { sleep: o.sleep } : {};
  const caches = new Map<FactSourceName, SourceCache>();
  const times = o.cacheSettings ?? cacheSettingsReader(o.dir);
  const cacheOf = (name: FactSourceName): SourceCache => {
    let cache = caches.get(name);
    if (cache === undefined) {
      cache = createSourceCache(fileCacheFiles(name, o.cacheRoot), { keptFor: (key, value) => sourceKeptFor(times())(key, value) });
      caches.set(name, cache);
    }
    return cache;
  };
  const lastfmLimiter = createLimiter(LASTFM_PER_SECOND, o.clock);
  const musicbrainzLimiter = createLimiter(1, o.clock);
  const listenbrainzLimiters = new Map<boolean, Limiter>();
  const listenbrainzLimiter = (hasToken: boolean): Limiter => {
    let limiter = listenbrainzLimiters.get(hasToken);
    if (limiter === undefined) {
      limiter = createLimiter(hasToken ? 2 : 1, o.clock);
      listenbrainzLimiters.set(hasToken, limiter);
    }
    return limiter;
  };

  const lastfmStore = fileLastfm(o.dir);
  const listenbrainzStore = fileListenbrainz(o.dir);
  const musicbrainzStore = fileMusicbrainz(o.dir);

  const musicbrainzOn = (cache: SourceCache): MusicbrainzClient =>
    createMusicbrainzClient({ fetch: fetchImpl, limiter: musicbrainzLimiter, cache, ...timing });
  // ListenBrainz's lookups: MusicBrainz's limiter, ListenBrainz's cache.
  const lookups = musicbrainzOn(cacheOf("listenbrainz"));

  const lastfmFor = (config: LastfmConfig): LastfmClient =>
    createLastfmClient({ apiKey: config.apiKey, username: config.username, fetch: fetchImpl, limiter: lastfmLimiter, cache: cacheOf("lastfm"), ...timing });
  const listenbrainzFor = (config: ListenbrainzConfig): ListenbrainzClient =>
    createListenbrainzClient({
      ...(config.token !== undefined && { token: config.token }),
      fetch: fetchImpl,
      limiter: listenbrainzLimiter(config.token !== undefined),
      cache: cacheOf("listenbrainz"),
      musicbrainz: lookups,
      ...timing,
    });

  let lastfmBuilt: { username: string; apiKey: string; client: LastfmClient } | undefined;
  let listenbrainzBuilt: { token: string | undefined; user: string | undefined; client: ListenbrainzClient } | undefined;
  let musicbrainzBuilt: MusicbrainzClient | undefined;

  const lastfm = (): LastfmClient | undefined => {
    const config = lastfmStore.read();
    if (config === undefined) return (lastfmBuilt = undefined);
    if (lastfmBuilt === undefined || lastfmBuilt.username !== config.username || lastfmBuilt.apiKey !== config.apiKey) {
      lastfmBuilt = { username: config.username, apiKey: config.apiKey, client: lastfmFor(config) };
    }
    return lastfmBuilt.client;
  };
  const listenbrainz = (): ListenbrainzClient | undefined => {
    const config = listenbrainzStore.read();
    if (config === undefined) return (listenbrainzBuilt = undefined);
    if (listenbrainzBuilt === undefined || listenbrainzBuilt.token !== config.token || listenbrainzBuilt.user !== config.user) {
      listenbrainzBuilt = { token: config.token, user: config.user, client: listenbrainzFor(config) };
    }
    return listenbrainzBuilt.client;
  };
  const musicbrainz = (): MusicbrainzClient | undefined => {
    if (musicbrainzStore.read() === undefined) {
      musicbrainzBuilt = undefined;
      return undefined;
    }
    musicbrainzBuilt ??= musicbrainzOn(cacheOf("musicbrainz"));
    return musicbrainzBuilt;
  };

  return {
    lastfm,
    listenbrainz,
    musicbrainz,
    similarSongs: (name) => (name === "lastfm" ? lastfm() : listenbrainz()),
    similarArtists: (name) => (name === "lastfm" ? lastfm() : listenbrainz()),
    lastfmFor,
    listenbrainzFor,
    clearCache: (name) => cacheOf(name).clear(),
  };
}

let processRegistry: SourceRegistry | undefined;

/** The process's one registry, built on first use. */
export function processSources(): SourceRegistry {
  processRegistry ??= sourceRegistry();
  return processRegistry;
}
