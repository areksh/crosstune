/**
 * The versions of a list (a playlist, or one kind of favourites): what it was
 * called and which songs it held, in order, with copies, when it was read.
 * A version never holds an entry id: Spotify's are positional, so nothing here
 * stores or compares one (ADR-0016, ADR-0017).
 */

import type { ServiceName } from "../services/names.js";

export type ListKind = "playlist" | "favourite-tracks" | "favourite-albums" | "favourite-artists";

/** `id` is the playlist's tagged id; the empty string for a favourites list. */
export interface ListKey {
  service: ServiceName;
  kind: ListKind;
  id: string;
}

/** What names a song that later vanishes. For an album or artist, `title` is its title or name. */
export interface SongInfo {
  title?: string;
  artist?: string;
  album?: string;
  isrc?: string;
}

export interface Version {
  at: string;
  name: string;
  ids: string[];
  /** Set on the version that records the list was gone. */
  deleted?: true;
  /**
   * Judged once, when it was captured: no History entry accounts for it, so
   * something other than crosstune changed the list. Never recomputed.
   */
  outside?: true;
}

export interface ListHistory {
  key: ListKey;
  versions: Version[];
  /** Every id any kept version names. */
  songs: Record<string, SongInfo>;
  /** The service account (its user id) the list was read as; set when the history is made and never changed. */
  account?: string;
}

export interface VersionRead {
  at: string;
  name: string;
  ids: string[];
  songs: Record<string, SongInfo>;
  /** The account the list was read as; recorded on the first version of a history only. */
  account?: string;
}

/** A deleted version is never the same as a read. */
export function sameContent(a: Version, b: { name: string; ids: readonly string[] }): boolean {
  return a.deleted !== true && a.name === b.name && a.ids.length === b.ids.length && a.ids.every((id, i) => id === b.ids[i]);
}

/**
 * Append what was read when it differs from the newest version.
 *
 * @throws {Error} when the read is earlier than the newest version: a clock set
 * back must not reorder history.
 */
function checkTime(at: string): void {
  if (Number.isNaN(Date.parse(at))) {
    throw new Error(`A version needs a time: got ${JSON.stringify(at)}`);
  }
}

export function addVersion(
  history: ListHistory | undefined,
  key: ListKey,
  read: VersionRead,
): { history: ListHistory; added: boolean } {
  checkTime(read.at);
  const current: ListHistory = history ?? { key, versions: [], songs: {}, ...(read.account !== undefined && { account: read.account }) };
  const newest = current.versions.at(-1);
  if (newest !== undefined) {
    if (Date.parse(read.at) < Date.parse(newest.at)) {
      throw new Error(`a read at ${read.at} is earlier than the newest version (${newest.at})`);
    }
    if (sameContent(newest, read)) {
      // Nothing new to keep, but the read may know more about the songs than the history does.
      const repaired = { ...current.songs };
      let changed = false;
      for (const id of new Set(read.ids)) {
        const info = read.songs[id];
        if (info !== undefined && JSON.stringify(info) !== JSON.stringify(current.songs[id])) {
          repaired[id] = info;
          changed = true;
        }
      }
      return { history: changed ? { ...current, songs: repaired } : current, added: false };
    }
  }
  return {
    history: {
      ...current,
      versions: [...current.versions, { at: read.at, name: read.name, ids: [...read.ids] }],
      songs: { ...current.songs, ...read.songs },
    },
    added: true,
  };
}

/** Record that the list is gone; nothing when the newest version already says so. */
export function markDeleted(history: ListHistory, at: string): ListHistory {
  checkTime(at);
  const newest = history.versions.at(-1);
  if (newest === undefined || newest.deleted === true) {
    return history;
  }
  return { ...history, versions: [...history.versions, { at, name: newest.name, ids: [], deleted: true }] };
}
