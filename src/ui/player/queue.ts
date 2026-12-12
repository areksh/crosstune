import type { ArtistId, TrackId } from "../../services/ids.js";

export interface QueueItem {
  id: TrackId;
  title: string;
  artist?: string;
  /** artistId, else "name:" + lowercased artist, else "id:" + id. */
  artistKey: string;
  album?: string;
  image?: string;
  duration?: number;
}

export type ShuffleMode = "off" | "songs" | "artists";
export type RepeatMode = "off" | "queue" | "one";

export interface QueueState {
  items: QueueItem[];
  /** Play order: indexes into `items`. */
  order: number[];
  /** Index into `order`; -1 when empty. */
  at: number;
  shuffle: ShuffleMode;
  repeat: RepeatMode;
}

/**
 * What a queue item is made from: the page's `Track` (src/web/api.ts) fits
 * structurally. Not imported from there, because the server tsconfig checks
 * src/ui without the DOM types that file needs.
 */
export interface QueueSource {
  id: TrackId;
  title: string;
  artist?: string;
  artistId?: ArtistId;
  album?: string;
  image?: string;
  duration?: number;
}

export function queueItemOf(track: QueueSource): QueueItem {
  const artistKey = track.artistId
    ? track.artistId
    : track.artist
      ? "name:" + track.artist.toLowerCase()
      : "id:" + track.id;
  const item: QueueItem = { id: track.id, title: track.title, artistKey };
  if (track.artist !== undefined) item.artist = track.artist;
  if (track.album !== undefined) item.album = track.album;
  if (track.image !== undefined) item.image = track.image;
  if (track.duration !== undefined) item.duration = track.duration;
  return item;
}

/** Fisher-Yates on a copy. */
function shuffled<T>(list: readonly T[], random: () => number): T[] {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    const a = out[i] as T;
    out[i] = out[j] as T;
    out[j] = a;
  }
  return out;
}

/**
 * Artists in random order, each artist's songs in random order, contiguous.
 * `firstKey`, when it names an artist among them, plays first.
 */
export function artistShuffleOrder(
  indexes: number[],
  items: QueueItem[],
  random: () => number,
  firstKey?: string,
): number[] {
  const groups = new Map<string, number[]>();
  for (const i of indexes) {
    const key = items[i]?.artistKey ?? "";
    const group = groups.get(key);
    if (group) group.push(i);
    else groups.set(key, [i]);
  }
  let keys = shuffled([...groups.keys()], random);
  if (firstKey !== undefined && groups.has(firstKey)) {
    keys = [firstKey, ...keys.filter((k) => k !== firstKey)];
  }
  return keys.flatMap((k) => shuffled(groups.get(k) ?? [], random));
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

/** A whole new play order over every item. */
function freshOrder(items: QueueItem[], mode: ShuffleMode, random: () => number): number[] {
  const all = range(items.length);
  if (mode === "songs") return shuffled(all, random);
  if (mode === "artists") return artistShuffleOrder(all, items, random);
  return all;
}

/**
 * The order with `first` (an item index) playing first and the other items
 * after it. Off: the list order is kept whole and `at` is where `first` sits.
 */
function orderFrom(
  items: QueueItem[],
  first: number,
  mode: ShuffleMode,
  random: () => number,
): { order: number[]; at: number } {
  if (mode === "off") return { order: range(items.length), at: first };
  const rest = range(items.length).filter((i) => i !== first);
  if (mode === "songs") return { order: [first, ...shuffled(rest, random)], at: 0 };
  const key = items[first]?.artistKey;
  return { order: [first, ...artistShuffleOrder(rest, items, random, key)], at: 0 };
}

const EMPTY = (s: QueueState): QueueState => ({ ...s, items: [], order: [], at: -1 });

export function startQueue(
  items: QueueItem[],
  startIndex: number,
  shuffle: ShuffleMode,
  repeat: RepeatMode,
  random: () => number,
): QueueState {
  if (items.length === 0) return { items: [], order: [], at: -1, shuffle, repeat };
  const first = Math.min(Math.max(0, Math.floor(startIndex)), items.length - 1);
  const { order, at } = orderFrom(items, first, shuffle, random);
  return { items: items.slice(), order, at, shuffle, repeat };
}

export function current(s: QueueState): QueueItem | undefined {
  const index = s.order[s.at];
  return index === undefined ? undefined : s.items[index];
}

export function upcoming(s: QueueState): QueueItem[] {
  if (s.at < 0) return [];
  return s.order.slice(s.at + 1).flatMap((i) => {
    const item = s.items[i];
    return item ? [item] : [];
  });
}

export function next(s: QueueState, random: () => number): QueueState | undefined {
  if (s.at < 0 || s.order.length === 0) return undefined;
  if (s.repeat === "one") return s;
  if (s.at + 1 < s.order.length) return { ...s, at: s.at + 1 };
  if (s.repeat === "queue") {
    return { ...s, order: freshOrder(s.items, s.shuffle, random), at: 0 };
  }
  return undefined;
}

export function previous(s: QueueState): QueueState {
  return s.at > 0 ? { ...s, at: s.at - 1 } : s;
}

export function setShuffle(s: QueueState, mode: ShuffleMode, random: () => number): QueueState {
  const cur = s.order[s.at];
  if (cur === undefined) return { ...s, shuffle: mode };
  const { order, at } = orderFrom(s.items, cur, mode, random);
  return { ...s, shuffle: mode, order, at };
}

export function setRepeat(s: QueueState, mode: RepeatMode): QueueState {
  return { ...s, repeat: mode };
}

/** Drop the items at these item indexes, renumbering the order. `at` is recomputed by the caller. */
function withoutItems(s: QueueState, drop: Set<number>): { items: QueueItem[]; order: number[] } {
  const newIndex = new Map<number, number>();
  const items: QueueItem[] = [];
  s.items.forEach((item, i) => {
    if (!drop.has(i)) {
      newIndex.set(i, items.length);
      items.push(item);
    }
  });
  const order = s.order.flatMap((i) => {
    const n = newIndex.get(i);
    return n === undefined ? [] : [n];
  });
  return { items, order };
}

export function moveUpcoming(s: QueueState, from: number, to: number): QueueState {
  const count = Math.max(0, s.order.length - s.at - 1);
  if (s.at < 0 || from < 0 || from >= count || to < 0 || to >= count || from === to) return s;
  const order = s.order.slice();
  const [moved] = order.splice(s.at + 1 + from, 1);
  order.splice(s.at + 1 + to, 0, moved as number);
  return { ...s, order };
}

export function removeUpcoming(s: QueueState, index: number): QueueState {
  const target = s.order[s.at + 1 + index];
  if (s.at < 0 || index < 0 || target === undefined) return s;
  const { items, order } = withoutItems(s, new Set([target]));
  return { ...s, items, order };
}

/** Everything after the current song goes; the current song and those played stay. */
export function clearUpcoming(s: QueueState): QueueState {
  if (s.at < 0) return s;
  const keep = new Set(s.order.slice(0, s.at + 1));
  const drop = new Set(s.order.slice(s.at + 1).filter((i) => !keep.has(i)));
  const { items, order } = withoutItems(s, drop);
  return { ...s, items, order };
}

/** Playing moves to the next song; when there is none the queue is empty. */
export function removeCurrent(s: QueueState, random: () => number): QueueState {
  const cur = s.order[s.at];
  if (cur === undefined) return s;
  const { items, order } = withoutItems(s, new Set([cur]));
  if (items.length === 0) return EMPTY(s);
  if (s.at < order.length) return { ...s, items, order, at: s.at };
  if (s.repeat === "queue") {
    return { ...s, items, order: freshOrder(items, s.shuffle, random), at: 0 };
  }
  return EMPTY(s);
}
