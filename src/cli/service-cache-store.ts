/**
 * Where a service's reads are kept (ADR-0023): `services/<service>/<account>/`
 * in the cache folder, the account named only by a hash of its id, so one
 * account's playlists are never served to another. Catalogue reads are
 * sharded as the fact sources' are; each saved playlist is a file of its own
 * under `playlists/`.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { kindOf, type ServiceCacheStore } from "../services/cached-service.js";
import type { CacheKind } from "../settings/cache.js";
import { FACT_SOURCES } from "../sources/names.js";
import type { ServiceName } from "../services/names.js";
import { createSourceCache } from "../sources/cache.js";
import { cacheDir } from "./config-dir.js";
import { fileCacheFiles, folderCacheFiles } from "./source-store.js";

/** More than the fact sources' 64: a full cache (200 MB) keeps each shard write under a megabyte. */
export const SERVICE_SHARDS = 256;

const hash = (text: string, length: number): string => createHash("sha256").update(text).digest("hex").slice(0, length);

export function serviceCacheStore(root: string = cacheDir(), service: ServiceName, accountId: string): ServiceCacheStore {
  const dir = join(root, "services", service, hash(accountId, 16));
  const playlists = join(dir, "playlists");
  const pathOf = (playlistId: string): string => join(playlists, `${hash(playlistId, 40)}.json`);
  const files = folderCacheFiles(dir);
  return {
    entries: (keptFor, now) => createSourceCache(files, { keptFor, now, shards: SERVICE_SHARDS }),
    playlists: {
      read: (playlistId) => {
        try {
          return JSON.parse(readFileSync(pathOf(playlistId), "utf8")) as unknown;
        } catch {
          return undefined;
        }
      },
      write: (playlistId, saved) => {
        mkdirSync(playlists, { recursive: true, mode: 0o700 });
        const temporary = `${pathOf(playlistId)}.${process.pid}.tmp`;
        writeFileSync(temporary, JSON.stringify(saved), { mode: 0o600 });
        renameSync(temporary, pathOf(playlistId));
      },
      remove: (playlistId) => rmSync(pathOf(playlistId), { force: true }),
    },
  };
}

/** Everything kept for a service, whichever account. */
export function removeServiceCache(root: string = cacheDir(), service: ServiceName): void {
  rmSync(join(root, "services", service), { recursive: true, force: true });
}

/** The folders under `dir`; none when it cannot be read. */
function foldersIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name));
  } catch {
    return [];
  }
}

/**
 * Empties the cache, or one kind of it: `playlists` the saved playlists,
 * `sources` and `sourcesUnknown` the fact sources' answers, any other kind its
 * entries in every service's folders.
 */
export function clearCache(root: string = cacheDir(), kind?: CacheKind | "playlists"): void {
  if (kind === undefined) {
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      return;
    }
    for (const name of names) {
      rmSync(join(root, name), { recursive: true, force: true });
    }
    return;
  }
  const accounts = foldersIn(join(root, "services")).flatMap(foldersIn);
  if (kind === "playlists") {
    for (const account of accounts) {
      rmSync(join(account, "playlists"), { recursive: true, force: true });
    }
    return;
  }
  if (kind === "sources" || kind === "sourcesUnknown") {
    for (const source of FACT_SOURCES) {
      createSourceCache(fileCacheFiles(source, root)).removeWhere((_key, value) => (value === null) === (kind === "sourcesUnknown"));
    }
    return;
  }
  for (const account of accounts) {
    createSourceCache(folderCacheFiles(account), { shards: SERVICE_SHARDS }).removeWhere((key, value) => kindOf(key, value) === kind);
  }
}
