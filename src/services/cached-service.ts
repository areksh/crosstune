/**
 * A service whose reads are kept in a cache on disk (ADR-0023), each kind for
 * the time the user set (../settings/cache.ts):
 *
 *  - Catalogue reads (songs, ISRC lookups, albums, artists, their top songs,
 *    releases and similar artists, searches) are kept by kind; a time of 0
 *    turns a kind off.
 *  - A playlist's songs are kept as one saved copy, used only by a view that
 *    asked (`withSavedPlaylists`), only on a service whose change mark moves
 *    with every edit, and only while the mark read now matches the copy's.
 *    Any write to the playlist through here drops the copy.
 *  - The playlist itself, the user's playlists and favourites, and every write
 *    go straight to the service.
 *
 * A cache that cannot be read is a miss; one that cannot be written is only
 * slower.
 */

import { CACHE_KINDS, keptMs, type CacheKind, type CacheSettings } from "../settings/cache.js";
import { exactKey, type SourceCache } from "../sources/cache.js";
import { normaliseIsrc } from "./isrc.js";
import type { PlaylistId } from "./ids.js";
import type { Track } from "./model.js";
import { STAMP_TRUSTED, stampOf } from "./playlist-stamp.js";
import { usesSavedPlaylists, wantsFreshSongs } from "./read-context.js";
import type { MusicService } from "./service.js";

const DAY_MS = 86_400_000;
/** A saved playlist not opened for this long is read again. */
export const PLAYLIST_KEPT_MS = 90 * DAY_MS;
/** How stale a saved copy's last-used time may get before it is written again. */
const USED_SLACK_MS = DAY_MS;

export interface SavedPlaylist {
  version: 1;
  /** The playlist's mark (../playlist-stamp.ts) when its songs were read. */
  stamp: string;
  usedAt: number;
  tracks: Track[];
}

export interface ServiceCacheStore {
  /** The cache of catalogue reads, with how long an entry is good for. */
  entries(keptFor: (key: string, value: unknown) => number, now: () => number): SourceCache;
  playlists: {
    read(playlistId: string): unknown;
    write(playlistId: string, saved: SavedPlaylist): void;
    remove(playlistId: string): void;
  };
}

/** The cached reads, by method, and the kind each is kept as. */
const KIND_OF: Record<string, CacheKind> = {
  getTrack: "track",
  isrc: "isrc",
  getAlbum: "album",
  getAlbumTracks: "album",
  getAlbumReleaseDate: "album",
  getArtist: "artist",
  getArtistTopTracks: "topTracks",
  getArtistReleases: "releases",
  getSimilarArtists: "similar",
  searchArtists: "search",
  searchAlbums: "search",
  searchTracks: "search",
};


/** The kind a kept entry is (its time and its Clear); undefined for none of ours. */
export function kindOf(key: string, value: unknown): CacheKind | undefined {
  const method = key.split("\u0000", 1)[0] ?? "";
  if (method === "isrc" && Array.isArray(value) && value.length === 0) {
    return "isrcMiss";
  }
  return KIND_OF[method];
}

/** A method that changes a playlist, named by its first argument. */
function changesPlaylist(method: string): boolean {
  return /Playlist/.test(method) && !/^(get|search|find|create)/.test(method);
}

function isSaved(value: unknown): value is SavedPlaylist {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const saved = value as Partial<SavedPlaylist>;
  return saved.version === 1 && typeof saved.stamp === "string" && typeof saved.usedAt === "number" && Array.isArray(saved.tracks);
}

function quietly(fn: () => void): void {
  try {
    fn();
  } catch {
    // The cache is only ever an aid.
  }
}

export function cachedService(
  service: MusicService,
  store: ServiceCacheStore,
  settings: () => CacheSettings,
  now: () => number = Date.now,
): MusicService {
  const entries = store.entries((key, value) => {
    const kind = kindOf(key, value);
    return kind === undefined || !CACHE_KINDS.includes(kind) ? 0 : keptMs(settings(), kind);
  }, now);

  /** `read`'s answer, from the cache when it is kept there; `undefined` answers are kept as null. */
  async function kept<T>(method: string, args: readonly unknown[], read: () => Promise<T>): Promise<T> {
    const key = exactKey(method, ...args.map((arg) => (arg === undefined ? "" : String(arg))));
    // A tool that judges whether songs play reads everything fresh: songs come from searches and albums too.
    if (!wantsFreshSongs()) {
      const hit = entries.get<T>(key);
      if (hit !== undefined) {
        return (hit.value ?? undefined) as T;
      }
    }
    const value = await read();
    entries.set(key, value ?? null);
    return value;
  }

  async function findByIsrc(isrcs: readonly string[]): Promise<Map<string, Track[]>> {
    const wanted = [...new Set(isrcs.map(normaliseIsrc))].filter((isrc) => isrc.length > 0);
    const found = new Map<string, Track[]>();
    const missing: string[] = [];
    for (const isrc of wanted) {
      const hit = wantsFreshSongs() ? undefined : entries.get<Track[]>(exactKey("isrc", isrc));
      if (hit === undefined || !Array.isArray(hit.value)) {
        missing.push(isrc);
      } else if (hit.value.length > 0) {
        found.set(isrc, hit.value);
      }
    }
    if (missing.length > 0) {
      const answer = await service.findByIsrc(missing);
      const kept: Array<readonly [string, Track[]]> = [];
      for (const isrc of missing) {
        const tracks = answer.get(isrc) ?? [];
        kept.push([exactKey("isrc", isrc), tracks]);
        if (tracks.length > 0) {
          found.set(isrc, tracks);
        }
      }
      // One write per shard, however many: a whole playlist's ISRCs at once.
      entries.setMany(kept);
    }
    return found;
  }

  async function getPlaylistTracks(playlistId: PlaylistId): Promise<Track[]> {
    if (!usesSavedPlaylists() || !settings().playlists || !STAMP_TRUSTED[service.name]) {
      return service.getPlaylistTracks(playlistId);
    }
    // Read before the songs: an edit made meanwhile leaves an older mark, so the next open reads again.
    const stamp = stampOf(await service.getPlaylist(playlistId));
    if (stamp === undefined) {
      return service.getPlaylistTracks(playlistId);
    }
    let saved: unknown;
    quietly(() => (saved = store.playlists.read(playlistId)));
    const t = now();
    if (isSaved(saved) && saved.stamp === stamp && t - saved.usedAt < PLAYLIST_KEPT_MS) {
      const copy = saved;
      if (t - copy.usedAt > USED_SLACK_MS) {
        quietly(() => store.playlists.write(playlistId, { ...copy, usedAt: t }));
      }
      return copy.tracks;
    }
    const tracks = await service.getPlaylistTracks(playlistId);
    quietly(() => store.playlists.write(playlistId, { version: 1, stamp, usedAt: t, tracks }));
    return tracks;
  }

  const own: Record<string, unknown> = { findByIsrc, getPlaylistTracks };
  return new Proxy(service, {
    get(target, property) {
      if (typeof property === "string" && Object.hasOwn(own, property)) {
        return own[property];
      }
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") {
        return value;
      }
      const method = value as (...args: unknown[]) => unknown;
      if (typeof property !== "string") {
        return method.bind(target);
      }
      if (Object.hasOwn(KIND_OF, property)) {
        return (...args: unknown[]) => kept(property, args, () => method.apply(target, args) as Promise<unknown>);
      }
      if (changesPlaylist(property)) {
        return async (...args: unknown[]) => {
          const drop = (): void => {
            if (typeof args[0] === "string") {
              const id = args[0];
              quietly(() => store.playlists.remove(id));
            }
          };
          drop();
          try {
            return await method.apply(target, args);
          } finally {
            drop();
          }
        };
      }
      return method.bind(target);
    },
  });
}
