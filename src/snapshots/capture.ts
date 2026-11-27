/**
 * One service's lists read into versions: its own playlists and the three
 * favourites lists. Only reads (`CaptureClient` names nothing that writes), and
 * a version is kept only from a read that succeeded: a read that failed, or an
 * empty one where there were songs, is never taken for "the list is now
 * empty", nor a missing playlist for "deleted" until two passes agree
 * (ADR-0016, ADR-0017: nothing here names an entry id).
 */

import type { SnapshotStore } from "../cli/snapshot-store.js";
import type { HistoryEntry } from "../features/history.js";
import { mapWithConcurrency, DEFAULT_CONCURRENCY } from "../features/concurrency.js";
import { isOwnPlaylist } from "../features/import-export.js";
import { labelOf } from "../services/errors.js";
import type { PlaylistId, UserId } from "../services/ids.js";
import type { Album, Artist, Playlist, Track } from "../services/model.js";
import type { ServiceName } from "../services/names.js";
import { addVersion, markDeleted, type ListHistory, type ListKey, type SongInfo } from "./model.js";
import { changedOutside } from "./outside.js";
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
  /** The lists whose new version was judged a change made outside crosstune. */
  outside: { key: ListKey; name: string; deleted?: true }[];
  /** Things the pass should say though the capture went on. */
  notes: string[];
}

/** One service's memory between captures. */
export interface ServiceSeen {
  /** Per playlist id: when a full list of playlists was first found without it. */
  seen: Record<string, string>;
  /** Per list: when an empty read was first held back. */
  pendingEmpty: Record<string, string>;
  /** The account the service's lists are captured as. */
  account?: string;
  /** When most of the playlists were first found missing, while that lasts. */
  largeAbsenceSince?: string;
}

export interface CaptureOptions {
  /** What crosstune wrote (History's entries), read when a version is judged; without it nothing is judged. */
  history?: () => readonly HistoryEntry[];
  /** The time now; a list's read ends at this, which is when the window for "crosstune wrote it" closes. */
  clock?: () => Date;
}

export const EMPTY_SEEN: ServiceSeen = { seen: {}, pendingEmpty: {} };

/** An empty read of a list that had songs is stored only when it comes again at least this long after the first. */
export const HOLD_EMPTY_MS = 12 * 3_600_000;

/** A playlist is called deleted when it is found missing again this long after it first was. */
export const MISSING_MS = 12 * 3_600_000;

/** A read missing more than half of the playlists that have a history, and more than this many, is not believed. */
const LARGE_ABSENCE_MIN = 5;

/** ... unless it has lasted this long. */
export const LARGE_ABSENCE_MS = 7 * 86_400_000;

/** A playlist the service counts at least this many songs of, read with fewer than half of them, was read incompletely. */
const COUNT_CHECKED_FROM = 10;

const LARGE_ABSENCE_NOTE = "Most of your playlists were not listed; nothing was marked as deleted.";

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

const otherAccount = (service: ServiceName): string =>
  `These snapshots belong to another ${labelOf(service)} account; sign in as it, or run crosstune forget ${service} to start afresh.`;

/**
 * Read one service and keep a version of every list that changed.
 *
 * @param seen this service's memory, as the last capture left it.
 * @returns the outcome, and the memory to keep. Never throws.
 */
export async function captureService(
  client: CaptureClient,
  store: SnapshotStore,
  seen: ServiceSeen,
  now: Date,
  options: CaptureOptions = {},
): Promise<{ outcome: CaptureOutcome; seen: ServiceSeen }> {
  const service = client.service;
  const outcome: CaptureOutcome = { service, ok: false, read: 0, changed: 0, deleted: 0, failed: [], touched: [], outside: [], notes: [] };
  const refuse = (error: string): { outcome: CaptureOutcome; seen: ServiceSeen } => ({ outcome: { ...outcome, error }, seen });
  let listed: Playlist[];
  let account: UserId | undefined;
  try {
    // Before anything else is read: whose lists are these?
    account = client.account()?.id;
    if (account !== undefined && seen.account !== undefined && seen.account !== account) {
      return refuse(otherAccount(service));
    }
    listed = await client.getUserPlaylists();
  } catch (error) {
    return refuse(lineOf(error));
  }
  outcome.ok = true;
  const owners: ReadonlySet<UserId> | undefined = account === undefined ? undefined : new Set([account]);
  const own = owners === undefined ? listed : listed.filter((playlist) => isOwnPlaylist(playlist, owners));
  const at = now.toISOString();
  const clock = options.clock ?? (() => new Date());
  /** Marks of this pass's reads that stay held back; a mark of a list not read now is dropped. */
  const pendingEmpty: Record<string, string> = {};

  const mine = (history: ListHistory | undefined): boolean => history?.account === undefined || account === undefined || history.account === account;

  /**
   * Judge the newest version of `history`, read at `readAt`: marked when no History entry
   * accounts for it. A first version is not judged; nor is anything when History cannot be read.
   */
  const judged = (history: ListHistory, readAt: Date): ListHistory => {
    if (options.history === undefined || history.versions.length < 2) {
      return history;
    }
    try {
      const last = history.versions[history.versions.length - 1] as ListHistory["versions"][number];
      if (!changedOutside(history, options.history(), readAt).some((change) => change.at === last.at)) {
        return history;
      }
      outcome.outside.push({ key: history.key, name: last.name, ...(last.deleted === true && { deleted: true as const }) });
      return { ...history, versions: [...history.versions.slice(0, -1), { ...last, outside: true as const }] };
    } catch (error) {
      const note = `what changed outside crosstune could not be worked out (${lineOf(error)})`;
      if (!outcome.notes.includes(note)) {
        outcome.notes.push(note);
      }
      return history;
    }
  };

  /** Keep a version of `key` from a read that succeeded, completed at `readAt`. */
  const keep = (key: ListKey, name: string, read: ListRead, readAt: Date): void => {
    outcome.read += 1;
    try {
      const history = store.load(key);
      if (!mine(history)) {
        outcome.failed.push({ key, error: otherAccount(service) });
        return;
      }
      const text = listText(key);
      const newest = history?.versions.at(-1);
      if (read.ids.length === 0 && newest !== undefined && newest.deleted !== true && newest.ids.length > 0) {
        const marked = seen.pendingEmpty[text];
        const heldFor = marked === undefined ? NaN : now.getTime() - Date.parse(marked);
        if (!(heldFor >= HOLD_EMPTY_MS)) {
          pendingEmpty[text] = heldFor >= 0 ? (marked as string) : at;
          return;
        }
      }
      const result = addVersion(history, key, { at, name, ids: read.ids, songs: read.songs, ...(account !== undefined && { account }) });
      if (result.history !== history) {
        store.save(thin(result.added ? judged(result.history, readAt) : result.history, now));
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
      const read = readOfTracks(await client.getPlaylistTracks(playlist.id));
      const counted = playlist.trackCount;
      if (counted !== undefined && counted >= COUNT_CHECKED_FROM && read.ids.length * 2 < counted) {
        throw new Error(`${playlist.name} was read incompletely (${read.ids.length} of ${counted})`);
      }
      return { playlist, read, error: undefined, readAt: clock() };
    } catch (error) {
      return { playlist, read: undefined, error: lineOf(error), readAt: clock() };
    }
  });
  for (const { playlist, read, error, readAt } of reads) {
    const key: ListKey = { service, kind: "playlist", id: String(playlist.id) };
    if (read === undefined) {
      outcome.failed.push({ key, error: error ?? "could not be read" });
    } else {
      keep(key, playlist.name, read, readAt);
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
      keep(key, name, read, clock());
    } catch (error) {
      outcome.failed.push({ key, error: lineOf(error) });
    }
  }

  // The list of playlists was read in full. A playlist with a history that is not in it is noted with
  // the time it was first missed, and called deleted when missed again 12 hours later or more; one
  // listed but no longer the user's is present. Most of the playlists missing at once is not believed
  // (until it has lasted a week): nothing is noted or deleted from such a read.
  const listedIds = new Set(listed.map((playlist) => String(playlist.id)));
  const kept = store
    .keys(service)
    .filter((candidate) => candidate.kind === "playlist")
    .flatMap((key) => {
      try {
        const history = store.load(key);
        return history === undefined || history.versions.at(-1)?.deleted === true ? [] : [{ key, history }];
      } catch (error) {
        outcome.failed.push({ key, error: lineOf(error) });
        return [];
      }
    });
  const missing = kept.filter(({ key }) => !listedIds.has(key.id));
  const large = missing.length > LARGE_ABSENCE_MIN && missing.length * 2 > kept.length;
  const absentSince = large ? (seen.largeAbsenceSince ?? at) : undefined;
  const believed = absentSince !== undefined && now.getTime() - Date.parse(absentSince) >= LARGE_ABSENCE_MS;
  const missingSince: Record<string, string> = {};
  if (large && !believed) {
    outcome.notes.push(LARGE_ABSENCE_NOTE);
    // What was noted of the playlists still missing stays; nothing new is.
    for (const { key } of missing) {
      const before = seen.seen[key.id];
      if (before !== undefined) {
        missingSince[key.id] = before;
      }
    }
  } else {
    for (const { key, history } of missing) {
      if (!mine(history)) {
        outcome.failed.push({ key, error: otherAccount(service) });
        continue;
      }
      const first = seen.seen[key.id];
      if (first === undefined || !(now.getTime() - Date.parse(first) >= MISSING_MS)) {
        missingSince[key.id] = first !== undefined && Date.parse(first) <= now.getTime() ? first : at;
        continue;
      }
      try {
        store.save(thin(judged(markDeleted(history, at), clock()), now));
        outcome.deleted += 1;
        outcome.touched.push(key);
      } catch (error) {
        outcome.failed.push({ key, error: lineOf(error) });
      }
    }
  }
  return {
    outcome,
    seen: {
      seen: missingSince,
      pendingEmpty,
      ...(account !== undefined && { account: seen.account ?? account }),
      ...(seen.account !== undefined && account === undefined && { account: seen.account }),
      ...(absentSince !== undefined && { largeAbsenceSince: absentSince }),
    },
  };
}
