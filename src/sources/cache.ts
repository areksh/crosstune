import { createHash } from "node:crypto";

/** Where the cache keeps its shards; the real files are `src/cli/source-store.ts`'s business. */
export interface CacheFiles {
  read(shard: string): string | undefined;
  /**
   * What tells one write of a shard from the next, whoever made it (another
   * process too); undefined when there is no such shard.
   */
  stamp(shard: string): string | undefined;
  write(shard: string, text: string): void;
  removeAll(): void;
  /**
   * Runs `fn` holding the shard's lock, so that a read-merge-write by another
   * process cannot slip in between and lose its entries; none: no lock.
   */
  lock?<T>(shard: string, fn: () => T): T;
}

export interface SourceCacheOptions {
  now?: () => number;
  /**
   * How long an entry is good for, in ms, decided when it is read (0: never);
   * by default 30 days, and 7 for a not-known answer.
   */
  keptFor?: (key: string, value: unknown) => number;
  /** How many shards (default {@link SHARDS}); more keeps each write small in a large cache. */
  shards?: number;
}

/** null: Last.fm said it does not know this. */
export type Cached<T> = { value: T | null };

export interface SourceCache {
  get<T>(key: string): Cached<T> | undefined;
  set<T>(key: string, value: T | null): void;
  /** Several at once, each shard written once. */
  setMany(entries: ReadonlyArray<readonly [string, unknown]>): void;
  /** Takes out every entry `matches` picks (the Settings page's Clear for one kind). */
  removeWhere(matches: (key: string, value: unknown) => boolean): void;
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

/** The key for one lookup where case matters (a service's ids): trimmed, joined by NUL. */
export function exactKey(method: string, ...parts: string[]): string {
  return [method, ...parts].map((p) => p.trim()).join("\u0000");
}

/** The key for one lookup: lower-cased, trimmed, joined by NUL. */
export function cacheKey(method: string, ...parts: string[]): string {
  return [method, ...parts].map((p) => p.trim().toLowerCase()).join("\u0000");
}

function shardOf(key: string, shards: number = SHARDS): string {
  const digest = createHash("sha1").update(key).digest();
  const n = shards <= 256 ? (digest[0] ?? 0) : digest.readUInt16BE(0);
  return (n % shards).toString(16).padStart(shards <= 256 ? 2 : 4, "0");
}

function shardName(n: number, shards: number): string {
  return n.toString(16).padStart(shards <= 256 ? 2 : 4, "0");
}

function defaultKeptFor(_key: string, value: unknown): number {
  return value === null ? UNKNOWN_KEPT_MS : KEPT_MS;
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
export function createSourceCache(files: CacheFiles, options: SourceCacheOptions | (() => number) = {}): SourceCache {
  const { now = Date.now, keptFor = defaultKeptFor, shards = SHARDS } = typeof options === "function" ? { now: options } : options;
  const isLive = (key: string, entry: Entry | undefined, t: number): entry is Entry =>
    entry !== undefined && entry !== null && typeof entry.at === "number" && t - entry.at < keptFor(key, entry.value);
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

  function setMany(added: ReadonlyArray<readonly [string, unknown]>): void {
    const byShard = new Map<string, Array<readonly [string, unknown]>>();
    for (const pair of added) {
      const name = shardOf(pair[0], shards);
      byShard.set(name, [...(byShard.get(name) ?? []), pair]);
    }
    for (const [name, pairs] of byShard) {
      const write = (): void => {
        const t = now();
        const entries: Record<string, Entry> = {};
        for (const [k, e] of Object.entries(readShard(name))) {
          if (isLive(k, e, t)) entries[k] = e;
        }
        for (const [key, value] of pairs) {
          entries[key] = { at: t, value: value ?? null };
        }
        parsed.delete(name);
        files.write(name, JSON.stringify({ version: 1, entries } satisfies Shard));
      };
      // A cache that cannot be written is only slower: the lookup still answers.
      try {
        if (files.lock === undefined) {
          write();
        } else {
          files.lock(name, write);
        }
      } catch {
        parsed.delete(name);
      }
    }
  }

  return {
    get<T>(key: string): Cached<T> | undefined {
      const shard = readShard(shardOf(key, shards));
      const entry = Object.hasOwn(shard, key) ? shard[key] : undefined;
      if (!isLive(key, entry, now())) return undefined;
      return { value: entry.value as T | null };
    },
    set<T>(key: string, value: T | null): void {
      setMany([[key, value]]);
    },
    setMany,
    removeWhere(matches: (key: string, value: unknown) => boolean): void {
      for (let n = 0; n < shards; n++) {
        const name = shardName(n, shards);
        const rewrite = (): void => {
          const entries = readShard(name);
          const kept = Object.fromEntries(Object.entries(entries).filter(([key, entry]) => !matches(key, entry?.value)));
          if (Object.keys(kept).length !== Object.keys(entries).length) {
            parsed.delete(name);
            files.write(name, JSON.stringify({ version: 1, entries: kept } satisfies Shard));
          }
        };
        try {
          if (files.lock === undefined) {
            rewrite();
          } else {
            files.lock(name, rewrite);
          }
        } catch {
          parsed.delete(name);
        }
      }
    },
    clear(): void {
      parsed.clear();
      files.removeAll();
    },
  };
}
