import type { QueueItem, QueueState } from "./queue.js";

export interface SavedPlayer {
  version: 1;
  state: QueueState;
  /** Seconds into the current song. */
  position: number;
  playing: boolean;
  /** Milliseconds since the epoch. */
  savedAt: number;
}

const MAX_AGE_MS = 12 * 60 * 60 * 1000;

export function toSaved(
  state: QueueState,
  position: number,
  playing: boolean,
  now: number,
): SavedPlayer {
  return { version: 1, state, position, playing, savedAt: now };
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function itemOf(raw: unknown): QueueItem | undefined {
  if (!isRecord(raw)) return undefined;
  const { id, title, artistKey, artist, album, image, duration } = raw;
  if (typeof id !== "string" || typeof title !== "string" || typeof artistKey !== "string") {
    return undefined;
  }
  const item: QueueItem = { id: id as QueueItem["id"], title, artistKey };
  if (typeof artist === "string") item.artist = artist;
  if (typeof album === "string") item.album = album;
  if (typeof image === "string") item.image = image;
  if (typeof duration === "number" && Number.isFinite(duration)) item.duration = duration;
  return item;
}

/** The saved player, or undefined for another version, anything malformed, or older than 12 hours. */
export function fromSaved(raw: unknown, now: number): SavedPlayer | undefined {
  if (!isRecord(raw) || raw["version"] !== 1) return undefined;
  const { state, position, playing, savedAt } = raw;
  if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) return undefined;
  if (now - savedAt > MAX_AGE_MS) return undefined;
  if (typeof position !== "number" || !Number.isFinite(position) || position < 0) return undefined;
  if (typeof playing !== "boolean") return undefined;
  if (!isRecord(state)) return undefined;
  const { items: rawItems, order, at, shuffle, repeat } = state;
  if (!Array.isArray(rawItems) || !Array.isArray(order)) return undefined;
  if (shuffle !== "off" && shuffle !== "songs" && shuffle !== "artists") return undefined;
  if (repeat !== "off" && repeat !== "queue" && repeat !== "one") return undefined;
  const items: QueueItem[] = [];
  for (const r of rawItems) {
    const item = itemOf(r);
    if (!item) return undefined;
    items.push(item);
  }
  if (order.length !== items.length) return undefined;
  const seen = new Set<number>();
  for (const i of order) {
    if (!Number.isInteger(i) || i < 0 || i >= items.length || seen.has(i)) return undefined;
    seen.add(i);
  }
  if (!Number.isInteger(at)) return undefined;
  const atNum = at as number;
  if (items.length === 0 ? atNum !== -1 : atNum < 0 || atNum >= items.length) return undefined;
  return {
    version: 1,
    state: { items, order: order as number[], at: atNum, shuffle, repeat },
    position,
    playing,
    savedAt,
  };
}
