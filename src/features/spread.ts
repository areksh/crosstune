/**
 * Keeping artists apart: the arrangement behind the `spread` order and the
 * playlist editor's "spread artists". It takes an order that is already
 * decided (a shuffle, usually) and moves as little as it must.
 */

import { normaliseArtistName } from "./track-filter.js";

/**
 * `items` with no key twice in a row where that can be done, otherwise
 * changing the order as little as it can: the next item is the first left with
 * another key, unless one key has so many left that they must go now.
 */
export function keepApart<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const left = items.map((item) => ({ item, key: keyOf(item) }));
  const counts = new Map<string, number>();
  left.forEach(({ key }) => counts.set(key, (counts.get(key) ?? 0) + 1));
  const out: T[] = [];
  let last: string | undefined;
  while (left.length > 0) {
    let pressing: string | undefined;
    for (const [key, count] of counts) {
      if (key !== last && count * 2 > left.length) {
        pressing = key;
      }
    }
    const index = left.findIndex(({ key }) => (pressing === undefined ? key !== last : key === pressing));
    const [next] = left.splice(Math.max(index, 0), 1);
    counts.set(next!.key, counts.get(next!.key)! - 1);
    last = next!.key;
    out.push(next!.item);
  }
  return out;
}

/**
 * The key of an artist by name: the normalised name. A song without an artist
 * is keyed by `unique` (its own id), so it clashes with nothing.
 */
export function artistNameKey(artist: string | undefined, unique: string): string {
  return artist === undefined ? `e:${unique}` : `n:${normaliseArtistName(artist)}`;
}
