/**
 * Which copies in a managed playlist are the job's, where the playlist's
 * entries have no ids of their own (Spotify; ADR-0017).
 *
 * A job owns the copies it put in, and in *respect* mode it only ever takes out
 * those (ADR-0007). Where entries have ids (Qobuz, TIDAL), the id is the copy,
 * and what the job owns is a list of ids kept from one pass to the next. On
 * Spotify an entry is named `<song>#<copy>`, counted afresh at each read, so a
 * kept name may be another copy by the next pass: had the user put in a copy
 * of their own and taken out the job's, theirs would go by the job's old name,
 * and the job would take it out when the song left the recipe.
 *
 * **What tells the copies apart.** Counting copies alone cannot: a user who
 * adds a copy and removes the job's leaves the playlist as it was, one copy of
 * the song. What does tell them apart is when each was put in: Spotify gives
 * every item its added date, which a move keeps and which a copy added later,
 * by hand, does not share. So a copy is known by its song and its added date
 * (its *key*), and the job keeps the key of each copy it owns. A pass finds
 * each such key in the playlist; one it does not find was taken out, by the
 * user or an undo, and is dismissed as on any other service.
 *
 * **Copies with one key.** Copies put in by one request share a date, and
 * nothing tells them apart; Spotify also re-adds the copies that stay of a
 * song one of whose copies is taken out (./../services/spotify/playlists.ts),
 * all at once, under a new date. The job therefore owns a key only while every
 * copy holding it is its own: after its own writes, a song whose copies came
 * back under a new date stays the job's only if every copy that came back was
 * the job's; if any was the user's, the job gives up those copies (it does not
 * dismiss them). The job's ownership of a key is then never shared with the
 * user, so finding fewer copies of it than the job owned means the user took
 * out some of the job's, and the job owns as many as are left. Where a key
 * still has more copies than the job owns (two items added in one second, by
 * the job and by somebody else), the job takes the *last* of them: it puts its
 * own at the end of the playlist, and the earlier copies, longest in place, are
 * the ones a listener is likeliest to have chosen.
 *
 * **What a copy without a date is.** Spotify dates every item it lets be added
 * now; an undated one is old, and never the job's. A job's state written
 * before this file kept only names; such an entry is looked for by its name
 * once more (as before, with the same risk, for that one pass) and kept by its
 * date from then on.
 */

import type { EntryId, TrackId } from "../services/ids.js";
import type { Track } from "../services/model.js";
import type { OwnedEntry } from "./model.js";
import { settlePending, type PresentEntry } from "./reconcile.js";

/** A playlist's entries as one read gives them. */
export function entriesOf(tracks: readonly Track[]): PresentEntry[] {
  return tracks.flatMap((track) =>
    track.playlistTrackId === undefined
      ? []
      : [
          {
            playlistTrackId: track.playlistTrackId,
            trackId: track.id,
            ...(track.addedAt !== undefined && { addedAt: track.addedAt }),
          },
        ],
  );
}

/** What identifies a copy over time; undefined for one without a date. */
function keyOf(entry: { trackId: TrackId; addedAt?: string }): string | undefined {
  return entry.addedAt === undefined ? undefined : `${entry.trackId} ${entry.addedAt}`;
}

function owning(entry: PresentEntry): OwnedEntry {
  return {
    playlistTrackId: entry.playlistTrackId,
    trackId: entry.trackId,
    ...(entry.addedAt !== undefined && { addedAt: entry.addedAt }),
  };
}

/** The name an owned copy that is no longer there goes by: no read names an entry so. */
function goneName(entry: OwnedEntry): EntryId {
  return `${entry.playlistTrackId}~gone` as EntryId;
}

/** The entries of a read by key, each taken once, the last of a key first. */
class Claims {
  readonly #entries: readonly PresentEntry[];
  readonly #byKey = new Map<string, number[]>();
  readonly #taken = new Set<number>();

  constructor(entries: readonly PresentEntry[]) {
    this.#entries = entries;
    entries.forEach((entry, place) => {
      const key = keyOf(entry);
      if (key !== undefined) {
        this.#byKey.set(key, [...(this.#byKey.get(key) ?? []), place]);
      }
    });
  }

  byKey(key: string | undefined): PresentEntry | undefined {
    const places = key === undefined ? undefined : this.#byKey.get(key);
    const place = [...(places ?? [])].reverse().find((p) => !this.#taken.has(p));
    return place === undefined ? undefined : this.take(place);
  }

  byName(entry: OwnedEntry): PresentEntry | undefined {
    const place = this.#entries.findIndex(
      (e) => e.playlistTrackId === entry.playlistTrackId && e.trackId === entry.trackId,
    );
    return place < 0 || this.#taken.has(place) ? undefined : this.take(place);
  }

  take(place: number): PresentEntry {
    this.#taken.add(place);
    return this.#entries[place]!;
  }

  /** The entries no claim took, in playlist order. */
  untaken(): { place: number; entry: PresentEntry }[] {
    return this.#entries.flatMap((entry, place) => (this.#taken.has(place) ? [] : [{ place, entry }]));
  }

  placeOf(entry: PresentEntry): number {
    return this.#entries.indexOf(entry);
  }
}

/**
 * The copies the job owns, named as this read of the playlist names them, for
 * {@link reconcile}: each kept key is found (a name, for an entry kept before
 * keys were); one that is not found keeps a name no read gives, so it counts
 * as taken out. `pending` is what a pass that failed part-way was writing,
 * named as the read the owned entries were kept from named them: an owned copy
 * it was taking out that is gone was the job's own doing, and is dropped rather
 * than dismissed; a copy of a song it was adding is the job's (see
 * {@link settlePending}).
 */
export function findOwned(
  stored: readonly OwnedEntry[],
  present: readonly PresentEntry[],
  pending?: { removed: readonly EntryId[]; added: readonly TrackId[] },
): OwnedEntry[] {
  const claims = new Claims(present);
  const removing = new Set(pending?.removed ?? []);
  const found = new Map<OwnedEntry, PresentEntry | undefined>();
  // Keys first: they are certain, and an old name must not take their copy.
  for (const entry of stored.filter((e) => e.addedAt !== undefined)) {
    found.set(entry, claims.byKey(keyOf(entry)));
  }
  for (const entry of stored.filter((e) => e.addedAt === undefined)) {
    found.set(entry, claims.byName(entry));
  }
  const owned = stored.flatMap((entry): OwnedEntry[] => {
    const copy = found.get(entry);
    if (copy !== undefined) {
      return [owning(copy)];
    }
    return removing.has(entry.playlistTrackId) ? [] : [{ ...entry, playlistTrackId: goneName(entry) }];
  });
  if (pending === undefined) {
    return owned;
  }
  const settled = settlePending(owned, present, { removed: [], added: pending.added });
  const byName = new Map(present.map((entry) => [entry.playlistTrackId, entry]));
  return settled.map((entry) => {
    const copy = byName.get(entry.playlistTrackId);
    return copy === undefined ? entry : owning(copy);
  });
}

/** What the job's own writes did, named as the read before them named it. */
export interface OwnWrites {
  /** Entries taken out. */
  removed: readonly EntryId[];
  /** Songs put in, once for each copy, and whether that copy is the job's. */
  added: readonly { trackId: TrackId; owned: boolean }[];
}

/**
 * The copies the job owns after its own writes, named as the read `after`
 * names them, each with its date: `owned` as `before` named them, less what it
 * took out, plus what it put in. A copy whose key is still there is the same
 * copy. Copies with a key the playlist did not have before came from the
 * writes -- added, or added again by Spotify as the copies that stay of a song
 * one of whose copies was taken out -- and are the job's only if every copy of
 * that song that went missing or was put in was the job's (see the top of this
 * file). Where a key has fewer copies than stayed, the user's are taken to be
 * the ones still there.
 */
export function carryOwned(
  owned: readonly OwnedEntry[],
  before: readonly PresentEntry[],
  after: readonly PresentEntry[],
  writes: OwnWrites,
): OwnedEntry[] {
  const removed = new Set(writes.removed);
  const ownedNames = new Set(owned.map((entry) => entry.playlistTrackId));
  const claims = new Claims(after);
  const kept: PresentEntry[] = [];
  const missing = new Map<TrackId, { ours: number; theirs: number }>();
  const count = (trackId: TrackId, ours: boolean) => {
    const tally = missing.get(trackId) ?? { ours: 0, theirs: 0 };
    tally[ours ? "ours" : "theirs"] += 1;
    missing.set(trackId, tally);
  };
  const staying = before.filter((entry) => !removed.has(entry.playlistTrackId));
  for (const ours of [false, true]) {
    for (const entry of staying.filter((e) => ownedNames.has(e.playlistTrackId) === ours)) {
      const copy = claims.byKey(keyOf(entry));
      if (copy === undefined) {
        count(entry.trackId, ours);
      } else if (ours) {
        kept.push(copy);
      }
    }
  }
  for (const add of writes.added) {
    count(add.trackId, add.owned);
  }
  const fresh = new Map<TrackId, PresentEntry[]>();
  for (const { entry } of claims.untaken()) {
    fresh.set(entry.trackId, [...(fresh.get(entry.trackId) ?? []), entry]);
  }
  for (const [trackId, copies] of fresh) {
    const { ours, theirs } = missing.get(trackId) ?? { ours: 0, theirs: 0 };
    if (theirs === 0 && ours >= copies.length && copies.every((copy) => copy.addedAt !== undefined)) {
      kept.push(...copies);
    }
  }
  return kept.sort((a, b) => claims.placeOf(a) - claims.placeOf(b)).map(owning);
}
