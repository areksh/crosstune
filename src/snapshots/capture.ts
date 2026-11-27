/**
 * One service's lists read into versions: its own playlists and the three
 * favourites lists. Only reads (`CaptureClient` names nothing that writes), and
 * a version is kept only from a read that succeeded: a read that failed, or an
 * empty one where there were songs, is never taken for "the list is now
 * empty", nor a missing playlist for "deleted" until two passes agree
 * (ADR-0016, ADR-0017: nothing here names an entry id).
 */

import type { SnapshotStore } from "../cli/snapshot-store.js";
import { mapWithConcurrency, DEFAULT_CONCURRENCY } from "../features/concurrency.js";
import { isOwnPlaylist } from "../features/import-export.js";
import type { PlaylistId, UserId } from "../services/ids.js";
import type { Album, Artist, Playlist, Track } from "../services/model.js";
import type { ServiceName } from "../services/names.js";
import { addVersion, markDeleted, type ListKey, type SongInfo } from "./model.js";
import { thin } from "./thin.js";

/** What a capture reads from a connected service. */
export interface CaptureClient {
  readonly service: ServiceName;
  account(): { id: UserId } | undefined;
  getUserPlaylists(): Promise<Playlist[]>;
  getPlaylistTracks(playlistId: PlaylistId): Promise<Track[]>;
  getFavoriteTracks(): Promise<Track[]>;
  getFavoriteAlbums(): Promise<Album[]>;
  getFavoriteArtists(): Promise<Artist[]>;
}

/**
 * A connected service handed to a capture with the reads and nothing else: the
 * writes of the service are not on what it is given, so a capture cannot make one.
 */
export function readOnly(service: ServiceName, client: Omit<CaptureClient, "service">): CaptureClient {
  return {
    service,
    account: () => client.account(),
    getUserPlaylists: () => client.getUserPlaylists(),
    getPlaylistTracks: (playlistId) => client.getPlaylistTracks(playlistId),
    getFavoriteTracks: () => client.getFavoriteTracks(),
    getFavoriteAlbums: () => client.getFavoriteAlbums(),
    getFavoriteArtists: () => client.getFavoriteArtists(),
  };
}

export interface CaptureOutcome {
  service: ServiceName;
  /** Whether the service's list of playlists was read; when not, nothing of it was captured. */
  ok: boolean;
  /** Lists read. */
  read: number;
  /** Lists that got a version. */
  changed: number;
  /** Playlists that got a deleted version. */
  deleted: number;
  failed: { key: ListKey; error: string }[];
  error?: string;
  /** Every list that got a version, a deleted one included. */
  touched: ListKey[];
}

/** One service's counts: per playlist id, passes in a row its full list of playlists lacked it; per list, when an empty read was first held back. */
export interface ServiceSeen {
  seen: Record<string, number>;
  pendingEmpty: Record<string, string>;
}

export const EMPTY_SEEN: ServiceSeen = { seen: {}, pendingEmpty: {} };

/** An empty read of a list that had songs is stored only when it comes again at least this long after the first. */
export const HOLD_EMPTY_MS = 12 * 3_600_000;

/** Passes in a row without a playlist before it is called deleted. */
const MISSING_PASSES = 2;

/** The key a list's counts are kept under. */
export const listText = (key: ListKey): string => `${key.service}:${key.kind}:${key.id}`;

/** An error as one short line with no credential in it. */
export function lineOf(error: unknown, max = 160): string {
  const text = (error instanceof Error ? error.message : String(error))
    .replace(/Authorization:[^\r\n]*/gi, "Authorization: ...")
    .replace(/\bBearer\s+[^\s"',;]{1,2000}/gi, "Bearer ...")
    .replace(/\s+/g, " ")
    .trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const FAVOURITES = [
  { kind: "favourite-tracks", name: "Favourite tracks" },
  { kind: "favourite-albums", name: "Favourite albums" },
  { kind: "favourite-artists", name: "Favourite artists" },
] as const;

const withVersion = (title: string, version: string | undefined): string => (version === undefined ? title : `${title} (${version})`);

function present(info: SongInfo): SongInfo {
  return Object.fromEntries(Object.entries(info).filter(([, value]) => value !== undefined)) as SongInfo;
}

function trackInfo(track: Track): SongInfo {
  return present({ title: withVersion(track.title, track.version), artist: track.artist, album: track.album, isrc: track.isrc });
}

interface ListRead {
  ids: string[];
  songs: Record<string, SongInfo>;
}

function readOfTracks(tracks: readonly Track[]): ListRead {
  const songs: Record<string, SongInfo> = {};
  for (const track of tracks) {
    songs[String(track.id)] = trackInfo(track);
  }
  return { ids: tracks.map((track) => String(track.id)), songs };
}

function readOfAlbums(albums: readonly Album[]): ListRead {
  const songs: Record<string, SongInfo> = {};
  for (const album of albums) {
    songs[String(album.id)] = present({ title: withVersion(album.title, album.version), artist: album.artist === "" ? undefined : album.artist });
  }
  return { ids: albums.map((album) => String(album.id)), songs };
}

function readOfArtists(artists: readonly Artist[]): ListRead {
  const songs: Record<string, SongInfo> = {};
  for (const artist of artists) {
    songs[String(artist.id)] = { title: artist.name };
  }
  return { ids: artists.map((artist) => String(artist.id)), songs };
}

/**
 * Read one service and keep a version of every list that changed.
 *
 * @param seen this service's counts, as the last capture left them.
 * @returns the outcome, and the counts to keep. Never throws.
 */
export async function captureService(
  client: CaptureClient,
  store: SnapshotStore,
  seen: ServiceSeen,
  now: Date,
): Promise<{ outcome: CaptureOutcome; seen: ServiceSeen }> {
  const service = client.service;
  const outcome: CaptureOutcome = { service, ok: false, read: 0, changed: 0, deleted: 0, failed: [], touched: [] };
  let listed: Playlist[];
  let owners: ReadonlySet<UserId> | undefined;
  try {
    listed = await client.getUserPlaylists();
    const account = client.account()?.id;
    owners = account === undefined ? undefined : new Set([account]);
  } catch (error) {
    return { outcome: { ...outcome, error: lineOf(error) }, seen };
  }
  outcome.ok = true;
  const own = owners === undefined ? listed : listed.filter((playlist) => isOwnPlaylist(playlist, owners));
  const at = now.toISOString();
  const pendingEmpty = { ...seen.pendingEmpty };

  /** Keep a version of `key` from a read that succeeded. */
  const keep = (key: ListKey, name: string, read: ListRead): void => {
    outcome.read += 1;
    try {
      const history = store.load(key);
      const text = listText(key);
      const newest = history?.versions.at(-1);
      if (read.ids.length === 0 && newest !== undefined && newest.deleted !== true && newest.ids.length > 0) {
        const marked = pendingEmpty[text];
        const heldFor = marked === undefined ? NaN : now.getTime() - Date.parse(marked);
        if (!(heldFor >= HOLD_EMPTY_MS)) {
          pendingEmpty[text] = heldFor >= 0 ? (marked as string) : at;
          return;
        }
      }
      delete pendingEmpty[text];
      const result = addVersion(history, key, { at, name, ids: read.ids, songs: read.songs });
      if (result.history !== history) {
        store.save(thin(result.history, now));
      }
      if (result.added) {
        outcome.changed += 1;
        outcome.touched.push(key);
      }
    } catch (error) {
      outcome.failed.push({ key, error: lineOf(error) });
    }
  };

  const reads = await mapWithConcurrency(own, DEFAULT_CONCURRENCY, async (playlist) => {
    try {
      return { playlist, read: readOfTracks(await client.getPlaylistTracks(playlist.id)), error: undefined };
    } catch (error) {
      return { playlist, read: undefined, error: lineOf(error) };
    }
  });
  for (const { playlist, read, error } of reads) {
    const key: ListKey = { service, kind: "playlist", id: String(playlist.id) };
    if (read === undefined) {
      outcome.failed.push({ key, error: error ?? "could not be read" });
    } else {
      keep(key, playlist.name, read);
    }
  }

  for (const { kind, name } of FAVOURITES) {
    const key: ListKey = { service, kind, id: "" };
    try {
      const read =
        kind === "favourite-tracks"
          ? readOfTracks(await client.getFavoriteTracks())
          : kind === "favourite-albums"
            ? readOfAlbums(await client.getFavoriteAlbums())
            : readOfArtists(await client.getFavoriteArtists());
      keep(key, name, read);
    } catch (error) {
      outcome.failed.push({ key, error: lineOf(error) });
    }
  }

  // The list of playlists was read in full: one that has a history and is not in it is counted, and
  // called deleted on the second pass in a row. One listed but no longer the user's is present.
  const listedIds = new Set(listed.map((playlist) => String(playlist.id)));
  const missing: Record<string, number> = {};
  for (const key of store.keys(service).filter((candidate) => candidate.kind === "playlist")) {
    if (listedIds.has(key.id)) {
      continue;
    }
    try {
      const history = store.load(key);
      if (history === undefined || history.versions.at(-1)?.deleted === true) {
        continue;
      }
      const passes = (seen.seen[key.id] ?? 0) + 1;
      if (passes < MISSING_PASSES) {
        missing[key.id] = passes;
        continue;
      }
      store.save(thin(markDeleted(history, at), now));
      outcome.deleted += 1;
      outcome.touched.push(key);
    } catch (error) {
      outcome.failed.push({ key, error: lineOf(error) });
    }
  }
  return { outcome, seen: { seen: missing, pendingEmpty } };
}
