/**
 * Putting a list back as one of its stored versions (snapshots), or bringing a
 * deleted playlist back. Resolve reads; commit writes.
 *
 * A version holds songs, not entries: a restore plans by SONG with counts, and
 * acts on the entries of the playlist as read at commit time (ADR-0016,
 * ADR-0017: Spotify's entry ids are positional, so none is ever kept or sent).
 *
 * The commit goes through these existing functions:
 *  - the songs that are missing are added FIRST with `addInOrder`
 *    (./playlist-add.ts), a repeated song in a request of its own, and the
 *    playlist is read back with `missingFrom` to see that they arrived. A
 *    failure after the adds leaves extra songs, never fewer than before;
 *  - the order and the removals are written by `savePlaylist`
 *    (./playlist-manager.ts), the editor's writer, as a `SaveRequest` built from
 *    that read: it refuses when the playlist changed meanwhile, removes, then
 *    reorders with `planOrder`, and reports a failure part-way;
 *  - the rename is `updatePlaylist`; a playlist that is gone, or `asNew`, is made
 *    with `createPlaylist` and `addInOrder` (not `createPlaylistWithTracks`,
 *    which sends the whole list in one request, and Qobuz adds a repeated song
 *    of one request once);
 *  - favourite tracks are only added and removed.
 */

import { withFreshSongs } from "../services/read-context.js";
import { isNotFound, labelOf } from "../services/errors.js";
import { checkAllOn, tagId, type EntryId, type PlaylistId, type TrackId, type UserId } from "../services/ids.js";
import { normaliseIsrc } from "../services/isrc.js";
import { SERVICES } from "../services/names.js";
import type { Playlist, Track } from "../services/model.js";
import type { SnapshotStore } from "../cli/snapshot-store.js";
import { trackInfo } from "../snapshots/capture.js";
import { clean, diffVersions, songLabel } from "../snapshots/diff.js";
import type { ListHistory, ListKey, SongInfo, Version } from "../snapshots/model.js";
import { DEFAULT_CONCURRENCY, mapWithConcurrency } from "./concurrency.js";
import { matchTracks, MemoryMatches, sameArtist, sameTitle, type MatchClient } from "./match.js";
import { addInOrder, missingFrom, type ConfirmedAddClient } from "./playlist-add.js";
import { stayingIds } from "./playlist-order.js";
import { savePlaylist, toEntries, type PlaylistReadClient, type SaveClient } from "./playlist-manager.js";

/** A version of more than this many songs is not restored: the services' own limits differ, and none is guessed beyond this. */
export const MAX_RESTORE_SONGS = 10_000;

/** What a restore reads and writes: a service, as the editor's writer needs it. */
export interface RestoreClient extends MatchClient, ConfirmedAddClient, SaveClient, PlaylistReadClient {
  getUserPlaylists(): Promise<Playlist[]>;
  account(): { id: UserId } | undefined;
  updatePlaylist(playlistId: PlaylistId, changes: { name?: string }): Promise<unknown>;
  getFavoriteTracks(): Promise<Track[]>;
  addFavoriteTracks(trackIds: readonly TrackId[]): Promise<void>;
  removeFavoriteTracks(trackIds: readonly TrackId[]): Promise<void>;
}

export interface RestorePlan {
  key: ListKey;
  /** The `at` of the version restored to. */
  version: string;
  /** The name the playlist will have: the version's, or the one asked for with `asNew`. */
  name: string;
  /**
   * The playlist as it was read to make this plan: commit refuses when it no
   * longer matches. "deleted": the service did not list it; "new": it is made
   * as a new playlist and the existing one is not read.
   */
  basis: { name: string; ids: string[] } | "deleted" | "new";
  rename?: { from: string; to: string };
  /** What is added; `foundAs`: another id found for a song the service no longer has under `id`. */
  add: { id: string; info?: SongInfo; count: number; foundAs?: string }[];
  remove: { id: string; info?: SongInfo; count: number }[];
  /** Songs that change place once the adds and removals are done. */
  moved: number;
  /** Could not be found again: left out. */
  missing: { id: string; info?: SongInfo }[];
  /** The ordered ids the playlist will hold. */
  result: string[];
  same: boolean;
  /** A playlist that is to be made already exists with this name and exactly these songs: it is not made again. */
  already?: { playlistId: string };
}

export interface RestoreResult {
  /** The playlist written to or made; empty for the favourites. */
  playlistId: string;
  added: number;
  removed: number;
  moved: number;
  created: boolean;
  renamed: boolean;
  /** The step that failed (those after it were not done), and why. */
  failed?: { step: string; reason: string };
  /** After a failure the playlist could not be read to see what was done. */
  unverified?: true;
}

/** A restore that is refused; `status` 409 (`stale`): the plan no longer matches the list, so it is made again, not corrected; 404: nothing is kept of the list. */
export class RestoreError extends Error {
  readonly status: 400 | 404 | 409;
  readonly stale: boolean;

  constructor(message: string, status: 400 | 404 | 409 = 400) {
    super(message);
    this.name = "RestoreError";
    this.status = status;
    this.stale = status === 409;
  }
}

const CHANGED = "The playlist changed since this was previewed; preview it again.";
const NOTHING = "Nothing to restore: the playlist is already as it was then.";

const counts = (ids: readonly string[]): Map<string, number> => {
  const map = new Map<string, number>();
  for (const id of ids) {
    map.set(id, (map.get(id) ?? 0) + 1);
  }
  return map;
};

/** Each id with which copy of it it is: the copies of a song are told apart by their order only. */
function labelled(ids: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return ids.map((id) => {
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return `${id}\u0000${n}`;
  });
}

/** `ids` with its last `n` copies of `from` replaced by `to`, or taken out when `to` is undefined. */
function replaceLast(ids: readonly string[], from: string, to: string | undefined, n: number): string[] {
  const out: (string | undefined)[] = [...ids];
  let left = n;
  for (let i = out.length - 1; i >= 0 && left > 0; i--) {
    if (out[i] === from) {
      out[i] = to;
      left--;
    }
  }
  return out.filter((id): id is string => id !== undefined);
}

interface Changes {
  /** Per id, how many more copies the playlist needs. */
  need: Map<string, number>;
  /** Per id, how many copies are too many. */
  extra: Map<string, number>;
  /** The ids to add, in the order they are added: the new copies, in the order of `result`. */
  appended: string[];
  /** The playlist's ids once the extra copies (the last ones) are out. */
  kept: string[];
  /** Songs that must change place once the adds and removals are done. */
  moved: number;
}

/** What turns the playlist's songs `current` into `result`, by song with counts. */
export function changesBetween(current: readonly string[], result: readonly string[]): Changes {
  const [have, want] = [counts(current), counts(result)];
  const need = new Map<string, number>();
  const extra = new Map<string, number>();
  for (const [id, n] of want) {
    if (n > (have.get(id) ?? 0)) {
      need.set(id, n - (have.get(id) ?? 0));
    }
  }
  for (const [id, n] of have) {
    if (n > (want.get(id) ?? 0)) {
      extra.set(id, n - (want.get(id) ?? 0));
    }
  }
  const taken = new Map<string, number>();
  const kept = current.filter((id) => {
    const n = (taken.get(id) ?? 0) + 1;
    taken.set(id, n);
    return n <= (want.get(id) ?? 0);
  });
  const seen = new Map<string, number>();
  const appended = result.filter((id) => {
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return n > (have.get(id) ?? 0);
  });
  const after = labelled([...kept, ...appended]);
  const moved = after.length - stayingIds(after as EntryId[], labelled(result) as EntryId[]).size;
  return { need, extra, appended, kept, moved };
}

const asRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** JSON with the keys of every object in order, so two plans compare whatever order their properties came in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    asRecord(inner) ? Object.fromEntries(Object.keys(inner).sort().map((key) => [key, inner[key]])) : inner,
  );
}

/** Whether two plans are the same plan, however their properties are ordered. */
export function samePlan(a: RestorePlan, b: RestorePlan): boolean {
  return asRecord(a) && asRecord(b) && canonical(a) === canonical(b);
}

type Now = { name: string; tracks: Track[] } | "deleted";

/** The playlist as it is now, or "deleted" when the service's list of playlists does not have it. A read that fails throws. */
async function readNow(client: RestoreClient, key: ListKey): Promise<Now> {
  const listed = (await client.getUserPlaylists()).find((playlist) => playlist.id === key.id);
  if (listed === undefined) {
    return "deleted";
  }
  const account = client.account()?.id;
  if (account !== undefined && listed.ownerId !== undefined && listed.ownerId !== account && listed.isCollaborative !== true) {
    throw new RestoreError("That playlist is not yours any more, so it cannot be restored.");
  }
  const [playlist, tracks] = await Promise.all([client.getPlaylist(key.id as PlaylistId), client.getPlaylistTracks(key.id as PlaylistId)]);
  return { name: playlist.name, tracks };
}

async function stillThere(client: MatchClient, id: string): Promise<boolean> {
  try {
    // Asked of the service, never the cache: a song gone is found again or left out.
    return (await withFreshSongs(() => client.getTrack(id as TrackId))).streamable !== false;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}

function refuseAnotherAccount(client: RestoreClient, history: ListHistory): void {
  const signedIn = client.account()?.id;
  if (history.account !== undefined && signedIn !== undefined && history.account !== signedIn) {
    throw new RestoreError(`This version belongs to another ${labelOf(history.key.service)} account.`);
  }
}

/** The version to restore to, refused when it cannot be. */
function versionOf(history: ListHistory, at: string): Version {
  const version = history.versions.find((candidate) => candidate.at === at);
  if (version === undefined) {
    throw new RestoreError("No such version.");
  }
  if (version.deleted === true) {
    throw new RestoreError("That is the record of the playlist's deletion; choose a version before it.");
  }
  if (version.ids.length > MAX_RESTORE_SONGS) {
    throw new RestoreError(`That version has more than ${MAX_RESTORE_SONGS.toLocaleString("en-US")} songs; it is too big to restore.`);
  }
  return version;
}

const present = (info: SongInfo): SongInfo => Object.fromEntries(Object.entries(info).filter(([, value]) => value !== undefined)) as SongInfo;

/**
 * Plan putting `key`'s list back as the version taken at `version`. Reads only.
 *
 * @throws {Error} when the version cannot be restored to, belongs to another
 *   account, or the service cannot be read (a read that fails is never taken
 *   for a playlist that is gone).
 */
export async function resolveRestore(
  client: RestoreClient,
  store: SnapshotStore,
  key: ListKey,
  version: string,
  options: { asNew?: { name: string } } = {},
): Promise<RestorePlan> {
  const history = store.load(key);
  if (history === undefined) {
    throw new RestoreError("No versions of that list are kept.", 404);
  }
  if (key.kind === "favourite-albums" || key.kind === "favourite-artists") {
    throw new RestoreError("Only playlists and favourite tracks can be restored; favourite albums and artists are shown only.");
  }
  const picked = versionOf(history, version);
  if (key.service !== client.name) {
    throw new RestoreError(`That list is on ${labelOf(key.service)}, not ${labelOf(client.name)}.`);
  }
  refuseAnotherAccount(client, history);
  const { asNew } = options;
  if (asNew !== undefined) {
    if (key.kind !== "playlist") {
      throw new RestoreError("Favourite tracks cannot be restored as a new playlist.");
    }
    if (asNew.name.trim() === "" || asNew.name.length > 200) {
      throw new RestoreError("A playlist needs a name of 1 to 200 characters.");
    }
  }

  let basis: RestorePlan["basis"];
  let current: Track[] = [];
  // An as-new restore never writes the playlist; one read of it says which of the version's songs the service still has.
  let readIds = new Set<string>();
  if (asNew !== undefined) {
    basis = "new";
    try {
      readIds = new Set((await client.getPlaylistTracks(key.id as PlaylistId)).map((track) => track.id));
    } catch {
      // Gone, or unreadable: each song is then asked about.
    }
  } else if (key.kind === "favourite-tracks") {
    current = await client.getFavoriteTracks();
    basis = { name: picked.name, ids: current.map((track) => track.id) };
  } else {
    const now = await readNow(client, key);
    if (now === "deleted") {
      basis = "deleted";
    } else {
      current = now.tracks;
      basis = { name: now.name, ids: current.map((track) => track.id) };
    }
  }
  const currentIds = typeof basis === "object" ? basis.ids : [];
  const songs: Record<string, SongInfo> = { ...Object.fromEntries(current.map((track) => [track.id, trackInfo(track)])), ...history.songs };
  const infoOf = (id: string): { info: SongInfo } | Record<string, never> => (songs[id] === undefined ? {} : { info: songs[id] });

  const diff = diffVersions({ at: picked.at, name: "", ids: currentIds }, { at: picked.at, name: "", ids: picked.ids }, songs);
  // A song the service swapped for another copy of the same recording stays as it is: same ISRC, and the same title and artist.
  const live = Object.fromEntries(current.map((track) => [track.id, trackInfo(track)]));
  let result = [...picked.ids];
  for (const swap of diff.swapped) {
    if (sameSong(live[swap.from], songs[swap.to])) {
      result = replaceLast(result, swap.to, swap.from, 1);
    } else {
      bump(diff.added, swap.to, songs);
      bump(diff.removed, swap.from, songs);
    }
  }

  // The songs the playlist lacks: does the service still have each?
  const have = counts(currentIds);
  const unknown = diff.added.filter((item) => (have.get(item.id) ?? 0) === 0 && !readIds.has(item.id));
  const checked = await mapWithConcurrency(unknown, DEFAULT_CONCURRENCY, async (item) => ({ item, there: await stillThere(client, item.id) }));
  const gone = checked.filter(({ there }) => !there).map(({ item }) => item);
  const found = await findAgain(client, gone, songs);
  const substitutions: { origin: string; written: string; count: number }[] = [];
  const missing: RestorePlan["missing"] = [];
  for (const [item, written] of found) {
    if (written === undefined) {
      result = replaceLast(result, item.id, undefined, item.count);
      missing.push({ id: item.id, ...infoOf(item.id) });
    } else {
      result = replaceLast(result, item.id, written, item.count);
      substitutions.push({ origin: item.id, written, count: item.count });
    }
  }

  const changes = changesBetween(currentIds, result);
  const need = new Map(changes.need);
  const add: RestorePlan["add"] = [];
  for (const { origin, written, count } of substitutions) {
    const take = Math.min(count, need.get(written) ?? 0);
    if (take > 0) {
      add.push({ id: origin, ...infoOf(origin), count: take, foundAs: written });
      need.set(written, (need.get(written) ?? 0) - take);
    }
  }
  for (const [id, n] of need) {
    if (n > 0) {
      add.push({ id, ...infoOf(id), count: n });
    }
  }
  add.sort((a, b) => result.indexOf(a.foundAs ?? a.id) - result.indexOf(b.foundAs ?? b.id));
  const remove: RestorePlan["remove"] = [...changes.extra].map(([id, count]) => ({ id, ...infoOf(id), count }));

  const favourites = key.kind === "favourite-tracks";
  const already = typeof basis === "string" ? await findCopy(client, asNew?.name ?? picked.name, result) : undefined;
  const moved = favourites ? 0 : changes.moved;
  const rename = !favourites && typeof basis === "object" && basis.name !== picked.name ? { from: basis.name, to: picked.name } : undefined;
  return {
    key,
    version: picked.at,
    name: asNew?.name ?? picked.name,
    basis,
    ...(rename !== undefined && { rename }),
    add,
    remove,
    moved,
    missing,
    result,
    same: typeof basis === "object" && add.length === 0 && remove.length === 0 && moved === 0 && rename === undefined,
    ...(already !== undefined && { already: { playlistId: already } }),
  };
}

/** Whether two stored songs are one recording: the same ISRC, and the same title and artist as the app compares songs. */
function sameSong(a: SongInfo | undefined, b: SongInfo | undefined): boolean {
  if (a?.title === undefined || b?.title === undefined || a.isrc === undefined || b.isrc === undefined || normaliseIsrc(a.isrc) !== normaliseIsrc(b.isrc)) {
    return false;
  }
  const asTrack = (info: SongInfo): Track => ({ id: "probe" as TrackId, title: info.title ?? "", ...(info.artist !== undefined && { artist: info.artist }) });
  return sameTitle(asTrack(a), asTrack(b)) && sameArtist(asTrack(a), asTrack(b));
}

/** One more of `id` in a diff's list. */
function bump(list: { id: string; info?: SongInfo; count: number }[], id: string, songs: Record<string, SongInfo>): void {
  const found = list.find((item) => item.id === id);
  if (found !== undefined) {
    found.count += 1;
  } else {
    list.push({ id, ...(songs[id] !== undefined && { info: songs[id] }), count: 1 });
  }
}

/** The playlist of the account with this name and exactly these songs in this order, if there is one. */
async function findCopy(client: RestoreClient, name: string, result: readonly string[]): Promise<string | undefined> {
  for (const playlist of (await client.getUserPlaylists()).filter((candidate) => candidate.name === name)) {
    if (sameIds((await client.getPlaylistTracks(playlist.id)).map((track) => track.id), result)) {
      return playlist.id;
    }
  }
  return undefined;
}

const existsMessage = (name: string): string => `A playlist called "${name}" with exactly these songs already exists.`;

/** For each song the service no longer has under its id, the id of the same song there, or undefined. */
async function findAgain(
  client: RestoreClient,
  gone: readonly { id: string; count: number }[],
  songs: Record<string, SongInfo>,
): Promise<[{ id: string; count: number }, string | undefined][]> {
  const other = SERVICES.find((service) => service !== client.name) ?? "qobuz";
  // The matcher looks for a song of another service; a stand-in id of another service makes it look here.
  const asked = gone.filter((item) => songs[item.id]?.title !== undefined || songs[item.id]?.isrc !== undefined);
  const probes: Track[] = asked.map((item, i) => {
    const info = songs[item.id] as SongInfo;
    return { id: tagId<TrackId>(other, `restore${i}`), title: info.title ?? "", ...(info.artist !== undefined && { artist: info.artist }), ...(info.album !== undefined && { album: info.album }), ...(info.isrc !== undefined && { isrc: info.isrc }) };
  });
  const matches = probes.length === 0 ? [] : await matchTracks(client, probes, new MemoryMatches());
  const failed = matches.find((match) => match.failed !== undefined);
  if (failed?.failed !== undefined) {
    throw new RestoreError(`A song could not be looked up (${failed.failed}); try again.`);
  }
  const answers = new Map(asked.map((item, i) => [item.id, matches[i]]));
  return gone.map((item): [typeof item, string | undefined] => {
    const match = answers.get(item.id);
    // Only the same recording: a match by name is a guess, and the song is then left out.
    return [item, match?.grade === "exact" ? match.track?.id : undefined];
  });
}

/** Why a plan cannot be what a resolve made, or undefined. */
function planProblem(plan: RestorePlan): string | undefined {
  const base = typeof plan.basis === "object" ? plan.basis.ids : [];
  const changes = changesBetween(base, plan.result);
  const written = new Map<string, number>();
  for (const item of plan.add) {
    const id = item.foundAs ?? item.id;
    written.set(id, (written.get(id) ?? 0) + item.count);
  }
  const removed = new Map<string, number>();
  for (const item of plan.remove) {
    removed.set(item.id, (removed.get(item.id) ?? 0) + item.count);
  }
  const equal = (a: Map<string, number>, b: Map<string, number>): boolean => a.size === b.size && [...a].every(([id, n]) => b.get(id) === n);
  const favourites = plan.key.kind === "favourite-tracks";
  if (!equal(written, changes.need) || !equal(removed, changes.extra) || (!favourites && plan.moved !== changes.moved)) {
    return "The plan does not add up; preview it again.";
  }
  return undefined;
}

const PREVIEW_AGAIN = "The plan does not match the version; preview it again.";

/**
 * Why a plan that makes a playlist (basis "deleted" or "new") is not what the
 * stored version gives, or undefined. Pure: the result must be the version's
 * ids in order, each either itself or the `foundAs` of an add for it, the songs
 * in `missing` left out, and nothing else; the rest of the plan follows from it.
 */
export function createPlanProblem(version: Pick<Version, "at" | "name" | "ids">, plan: RestorePlan): string | undefined {
  if (plan.basis !== "deleted" && plan.basis !== "new") {
    return PREVIEW_AGAIN;
  }
  const named = plan.basis === "deleted" ? plan.name === version.name : plan.name.trim() !== "" && plan.name.length <= 200;
  if (plan.key.kind !== "playlist" || plan.version !== version.at || !named || plan.rename !== undefined || plan.remove.length > 0 || plan.moved !== 0 || plan.same) {
    return PREVIEW_AGAIN;
  }
  const occurrences = counts(version.ids);
  const putInPlace = new Map<string, string>();
  for (const item of plan.add) {
    if (item.foundAs !== undefined) {
      if (putInPlace.has(item.id) || item.count !== occurrences.get(item.id)) {
        return PREVIEW_AGAIN;
      }
      putInPlace.set(item.id, item.foundAs);
    }
  }
  const missing = new Set(plan.missing.map((item) => item.id));
  if (missing.size !== plan.missing.length || [...missing, ...putInPlace.keys()].some((id) => !occurrences.has(id)) || [...putInPlace.keys()].some((id) => missing.has(id))) {
    return PREVIEW_AGAIN;
  }
  const expected = version.ids.filter((id) => !missing.has(id)).map((id) => putInPlace.get(id) ?? id);
  return sameIds(expected, plan.result) ? planProblem(plan) : PREVIEW_AGAIN;
}

/**
 * Check a plan that makes a playlist against the stored version, without
 * asking the service about every song again: the plan must be what the
 * version gives, and each song put in place of a vanished one must still be
 * what the matcher finds for that song.
 *
 * @throws {RestoreError} (409 when the plan is not right) for a plan that is not the version's.
 */
export async function verifyCreatePlan(client: RestoreClient, store: SnapshotStore, plan: RestorePlan): Promise<void> {
  const history = store.load(plan.key);
  if (history === undefined) {
    throw new RestoreError("No versions of that list are kept.", 404);
  }
  const version = versionOf(history, plan.version);
  if (plan.key.service !== client.name) {
    throw new RestoreError(`That list is on ${labelOf(plan.key.service)}, not ${labelOf(client.name)}.`);
  }
  refuseAnotherAccount(client, history);
  const problem = createPlanProblem(version, plan);
  if (problem !== undefined) {
    throw new RestoreError(problem, 409);
  }
  const replaced = plan.add.filter((item) => item.foundAs !== undefined);
  for (const [item, found] of await findAgain(client, replaced, history.songs)) {
    if (found !== replaced.find((candidate) => candidate.id === item.id)?.foundAs) {
      throw new RestoreError("A song that was found again is not what is found now; preview it again.", 409);
    }
  }
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const songs = (n: number): string => `${n} ${n === 1 ? "song" : "songs"}`;

/**
 * Write a plan: the songs that are missing first, then the order and the
 * removals, then the name. It re-reads the playlist and refuses when it is not
 * as the plan was made from.
 *
 * @throws {Error} when there is nothing to restore, the plan does not add up,
 *   or the playlist changed since the plan. A failure part-way is returned in
 *   `failed`: what was done stays done.
 */
export async function commitRestore(client: RestoreClient, plan: RestorePlan): Promise<RestoreResult> {
  if (plan.same) {
    throw new RestoreError(NOTHING);
  }
  if (client.name !== plan.key.service) {
    throw new RestoreError(`That list is on ${labelOf(plan.key.service)}, not ${labelOf(client.name)}.`);
  }
  const problem = planProblem(plan);
  if (problem !== undefined) {
    throw new RestoreError(problem);
  }
  if (plan.key.kind === "favourite-tracks") {
    return commitFavourites(client, plan);
  }
  if (plan.basis === "new") {
    return commitMade(client, plan);
  }
  const now = await readNow(client, plan.key);
  if (plan.basis === "deleted") {
    if (now !== "deleted") {
      throw new RestoreError(CHANGED, 409);
    }
    return commitMade(client, plan);
  }
  if (now === "deleted" || now.name !== plan.basis.name || !sameIds(now.tracks.map((track) => track.id), plan.basis.ids)) {
    throw new RestoreError(CHANGED, 409);
  }
  return commitInPlace(client, plan, now.tracks);
}

async function commitFavourites(client: RestoreClient, plan: RestorePlan): Promise<RestoreResult> {
  const result: RestoreResult = { playlistId: "", added: 0, removed: 0, moved: 0, created: false, renamed: false };
  const before = (await client.getFavoriteTracks()).map((track) => track.id as string);
  if (plan.basis === "new" || plan.basis === "deleted" || !sameIds(before, plan.basis.ids)) {
    throw new RestoreError(CHANGED, 409);
  }
  const changes = changesBetween(before, plan.result);
  const adding = [...new Set(changes.appended)] as TrackId[];
  let step = "Add songs";
  try {
    if (adding.length > 0) {
      await client.addFavoriteTracks(adding);
      const after = new Set((await client.getFavoriteTracks()).map((track) => track.id as string));
      result.added = adding.filter((id) => after.has(id)).length;
      const lost = adding.length - result.added;
      if (lost > 0) {
        result.failed = { step, reason: `${songs(lost)} did not arrive (the service no longer offers ${lost === 1 ? "it" : "them"}); nothing was removed` };
        return result;
      }
    }
    step = "Remove songs";
    const going = [...changes.extra.keys()] as TrackId[];
    if (going.length > 0) {
      await client.removeFavoriteTracks(going);
      result.removed = going.length;
    }
  } catch (error) {
    result.failed = { step, reason: messageOf(error) };
  }
  return result;
}

/** A playlist that is gone, or a new one: made, filled in order and read back. */
async function commitMade(client: RestoreClient, plan: RestorePlan): Promise<RestoreResult> {
  checkAllOn(client, plan.result as TrackId[]);
  // A second commit of the same plan (a double submit, a retry) must not make a second copy.
  if ((await findCopy(client, plan.name, plan.result)) !== undefined) {
    throw new RestoreError(existsMessage(plan.name), 409);
  }
  // Restore does not restore visibility: it is made private.
  const made = await client.createPlaylist(plan.name, { isPublic: false });
  const result: RestoreResult = { playlistId: made.id, added: 0, removed: 0, moved: 0, created: true, renamed: false };
  try {
    if (plan.result.length > 0) {
      await addInOrder(client, made.id, plan.result as TrackId[]);
    }
  } catch (error) {
    result.failed = { step: "Add songs", reason: messageOf(error) };
  }
  try {
    const got = (await client.getPlaylistTracks(made.id)).map((track) => track.id as string);
    const lost = missingFrom(plan.result as TrackId[], got as TrackId[]).length;
    result.added = plan.result.length - lost;
    if (lost > 0 && result.failed === undefined) {
      result.failed = { step: "Add songs", reason: `${songs(lost)} did not arrive (the service no longer offers ${lost === 1 ? "it" : "them"})` };
    }
  } catch {
    result.unverified = true;
    result.added = result.failed === undefined ? plan.result.length : 0;
  }
  return result;
}

/** The playlist as it is, put to the plan: adds, then the editor's writer, then the name. */
async function commitInPlace(client: RestoreClient, plan: RestorePlan, before: Track[]): Promise<RestoreResult> {
  const id = plan.key.id as PlaylistId;
  const base = plan.basis === "deleted" || plan.basis === "new" ? [] : plan.basis.ids;
  const changes = changesBetween(base, plan.result);
  const result: RestoreResult = { playlistId: id, added: 0, removed: 0, moved: 0, created: false, renamed: false };

  let tracks = before;
  if (changes.appended.length > 0) {
    try {
      await addInOrder(client, id, changes.appended as TrackId[]);
    } catch (error) {
      result.failed = { step: "Add songs", reason: `${messageOf(error)}; nothing was removed` };
    }
    try {
      tracks = await client.getPlaylistTracks(id);
    } catch {
      result.unverified = true;
      result.failed ??= { step: "Add songs", reason: "the playlist could not be read to see that the songs arrived; nothing was removed" };
      return result;
    }
    const now = tracks.map((track) => track.id as string);
    result.added = changes.appended.length - missingFrom(changes.appended as TrackId[], now as TrackId[]).length;
    const arrived = now.slice(base.length);
    const onlyAdds = sameIds(now.slice(0, base.length), base) && missingFrom(arrived as TrackId[], changes.appended as TrackId[]).length === 0;
    const lost = changes.appended.length - arrived.length;
    if (onlyAdds && lost > 0 && result.failed === undefined) {
      result.failed = { step: "Add songs", reason: `${songs(lost)} did not arrive (the service no longer offers ${lost === 1 ? "it" : "them"}); nothing was removed` };
    }
    if (result.failed !== undefined) {
      return result;
    }
    // Anything else on the playlist than what was there and what was added is somebody else's change: it is not for this restore to take out.
    if (!onlyAdds || !sameIds(arrived, changes.appended)) {
      result.failed = { step: "Remove songs", reason: "the playlist changed while it was being restored; nothing was removed" };
      return result;
    }
  }

  // The entries as this read names them: the first copies of a song stay, the last go, the rest follow the result.
  const entries = toEntries(tracks);
  const want = counts(plan.result);
  const names = labelled(entries.map((entry) => entry.id));
  const entryOf = new Map(names.map((name, i) => [name, entries[i]!.playlistTrackId]));
  const remove = entries.filter((_, i) => Number(names[i]!.split("\u0000")[1]) > (want.get(entries[i]!.id) ?? 0)).map((entry) => entry.playlistTrackId);
  const order = labelled(plan.result).map((name) => entryOf.get(name));
  if (order.some((entry) => entry === undefined)) {
    result.failed = { step: "Reorder the playlist", reason: "the playlist does not hold the songs it should; nothing was changed" };
    return result;
  }
  const arranged = order as EntryId[];
  const inPlace = remove.length === 0 && sameIds(entries.map((entry) => entry.playlistTrackId), arranged);
  if (!inPlace) {
    let saved: Awaited<ReturnType<typeof savePlaylist>>;
    try {
      saved = await savePlaylist(client, { playlistId: id, base: entries.map((entry) => entry.playlistTrackId), order: arranged, remove, moves: [] });
    } catch (error) {
      // The writer could not read the playlist: nothing of it was written.
      result.failed = { step: "Remove songs", reason: messageOf(error) };
      return result;
    }
    if (saved.status === "changed") {
      result.failed = { step: "Remove songs", reason: "the playlist changed while it was being restored; nothing was removed" };
      return result;
    }
    result.removed = saved.removed;
    if (saved.failed !== undefined) {
      result.failed = saved.failed;
      if (saved.unverified === true) {
        result.unverified = true;
      }
      return result;
    }
    result.moved = plan.moved;
  }

  if (plan.rename !== undefined) {
    try {
      await client.updatePlaylist(id, { name: plan.rename.to });
      result.renamed = true;
    } catch (error) {
      result.failed = { step: "Rename the playlist", reason: messageOf(error) };
    }
  }
  return result;
}

// ---- Words ------------------------------------------------------------------

/** "2026-03-02 05:00 UTC". */
function when(at: string): string {
  return `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
}

const copies = (n: number): string => (n > 1 ? ` (${n} copies)` : "");

/** A plan as lines: everything that will be written, and what cannot be found. */
export function formatRestorePlan(plan: RestorePlan): string {
  const name = clean(plan.name);
  const favourites = plan.key.kind === "favourite-tracks";
  const lines: string[] = [
    plan.basis === "deleted"
      ? `Bring back "${name}" as it was on ${when(plan.version)}.`
      : plan.basis === "new"
        ? `Make a new playlist "${name}" from the version of ${when(plan.version)}.`
        : favourites
          ? `Restore your favourite tracks to their version of ${when(plan.version)}.`
          : `Restore "${name}" to its version of ${when(plan.version)}.`,
  ];
  if (plan.same) {
    lines.push(NOTHING);
  }
  if (plan.already !== undefined) {
    lines.push(existsMessage(clean(plan.name)));
  }
  const total = (items: { count: number }[]): number => items.reduce((sum, item) => sum + item.count, 0);
  if (plan.add.length > 0) {
    lines.push(`Add ${songs(total(plan.add))}:`);
    for (const item of plan.add) {
      lines.push(`  + ${songLabel(item.id, item.info)}${copies(item.count)}${item.foundAs === undefined ? "" : " (found again as another copy)"}`);
    }
  }
  if (plan.remove.length > 0) {
    lines.push(`Remove ${songs(total(plan.remove))}:`);
    for (const item of plan.remove) {
      lines.push(`  - ${songLabel(item.id, item.info)}${copies(item.count)}`);
    }
  }
  if (plan.moved > 0) {
    lines.push(plan.moved === 1 ? "1 song moves." : `${plan.moved} songs move.`);
  }
  if (plan.rename !== undefined) {
    lines.push(`Rename "${clean(plan.rename.from)}" to "${clean(plan.rename.to)}".`);
  }
  if (plan.missing.length > 0) {
    lines.push("Cannot be found, left out:");
    for (const item of plan.missing) {
      lines.push(`  ? ${songLabel(item.id, item.info)}`);
    }
  }
  return lines.join("\n");
}

/** What was done, as one line. */
export function resultLine(plan: RestorePlan, done: RestoreResult): string {
  const name = clean(plan.name);
  const favourites = plan.key.kind === "favourite-tracks";
  const what = favourites ? "your favourite tracks" : `"${name}"`;
  if (done.failed !== undefined) {
    const verb = plan.basis === "deleted" ? "Brought back" : plan.basis === "new" ? "Made" : "Restored";
    return `${verb} ${what} only in part: added ${done.added}, removed ${done.removed}. "${done.failed.step}" failed (${done.failed.reason}); nothing after it was done.`;
  }
  if (plan.basis === "deleted") {
    return `Brought back "${name}" with ${songs(done.added)}.`;
  }
  if (plan.basis === "new") {
    return `Restored a version as a new playlist "${name}" with ${songs(done.added)}.`;
  }
  const parts = [`added ${done.added}`, `removed ${done.removed}`, ...(favourites ? [] : [`${done.moved} moved`]), ...(done.renamed ? ["renamed"] : [])];
  return `Restored ${what}: ${parts.join(", ")}.`;
}

/** What History calls the entry a restore makes. */
export function restoreLabel(plan: RestorePlan): string {
  const day = plan.version.slice(0, 10);
  const name = clean(plan.name);
  if (plan.basis === "deleted") {
    return `Brought back "${name}"`;
  }
  if (plan.basis === "new") {
    return `Restored version of ${day} as a new playlist "${name}"`;
  }
  return plan.key.kind === "favourite-tracks" ? `Restored favourite tracks to their version of ${day}` : `Restored "${name}" to its version of ${day}`;
}
