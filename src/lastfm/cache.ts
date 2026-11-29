import { createHash } from "node:crypto";

/** Where the cache keeps its shards; the real files are `src/cli/lastfm-store.ts`'s business. */
export interface CacheFiles {
  read(shard: string): string | undefined;
  /**
   * What tells one write of a shard from the next, whoever made it (another
   * process too); undefined when there is no such shard.
   */
  stamp(shard: string): string | undefined;
  write(shard: string, text: string): void;
  removeAll(): void;
}

/** null: Last.fm said it does not know this. */
export type Cached<T> = { value: T | null };

export interface LastfmCache {
  get<T>(key: string): Cached<T> | undefined;
  set<T>(key: string, value: T | null): void;
  clear(): void;
}

export const KEPT_MS = 30 * 86_400_000;
export const UNKNOWN_KEPT_MS = 7 * 86_400_000;
export const SHARDS = 64;

interface Entry {
  at: number;
  value: unknown;
}
interface Shard {
  version: 1;
  entries: Record<string, Entry>;
}

/** The key for one lookup: lower-cased, trimmed, joined by NUL. */
export function cacheKey(method: string, ...parts: string[]): string {
  return [method, ...parts].map((p) => p.trim().toLowerCase()).join("\u0000");
}

function shardOf(key: string): string {
  const first = createHash("sha1").update(key).digest()[0] ?? 0;
  return (first % SHARDS).toString(16).padStart(2, "0");
}

function keptFor(entry: Entry): number {
  return entry.value === null ? UNKNOWN_KEPT_MS : KEPT_MS;
}

function isLive(entry: Entry, now: number): boolean {
  return now - entry.at < keptFor(entry);
}

function parseShard(files: CacheFiles, name: string): Record<string, Entry> {
  let text: string | undefined;
  try {
    text = files.read(name);
  } catch {
    return {};
  }
  if (text === undefined) return {};
  try {
    const parsed = JSON.parse(text) as Partial<Shard> | null;
    if (!parsed || parsed.version !== 1 || typeof parsed.entries !== "object" || parsed.entries === null) return {};
    return parsed.entries as Record<string, Entry>;
  } catch {
    return {};
  }
}

/**
 * A 30-day cache of Last.fm's answers over injected files. A parsed shard is
 * kept while its file's stamp is unchanged, so a run that looks up thousands
 * of keys parses each shard once; a write by anyone, here or in another
 * process, changes the stamp and the shard is read again.
 */
export function createLastfmCache(files: CacheFiles, now: () => number = Date.now): LastfmCache {
  const parsed = new Map<string, { stamp: string; entries: Record<string, Entry> }>();

  function readShard(name: string): Record<string, Entry> {
    let stamp: string | undefined;
    try {
      stamp = files.stamp(name);
    } catch {
      stamp = undefined;
    }
    if (stamp === undefined) {
      parsed.delete(name);
      return {};
    }
    const kept = parsed.get(name);
    if (kept !== undefined && kept.stamp === stamp) return kept.entries;
    // Stamped before reading: a write in between leaves an older stamp, so the next lookup reads again.
    const entries = parseShard(files, name);
    parsed.set(name, { stamp, entries });
    return entries;
  }

  return {
    get<T>(key: string): Cached<T> | undefined {
      const shard = readShard(shardOf(key));
      const entry = Object.hasOwn(shard, key) ? shard[key] : undefined;
      if (!entry || typeof entry.at !== "number" || !isLive(entry, now())) return undefined;
      return { value: entry.value as T | null };
    },
    set<T>(key: string, value: T | null): void {
      const name = shardOf(key);
      const t = now();
      const entries: Record<string, Entry> = {};
      for (const [k, e] of Object.entries(readShard(name))) {
        if (e && typeof e.at === "number" && isLive(e, t)) entries[k] = e;
      }
      entries[key] = { at: t, value };
      parsed.delete(name);
      files.write(name, JSON.stringify({ version: 1, entries } satisfies Shard));
    },
    clear(): void {
      parsed.clear();
      files.removeAll();
    },
  };
}
