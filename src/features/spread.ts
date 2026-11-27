/**
 * Keeping artists apart: the arrangement behind the `spread` order and the
 * playlist editor's "spread artists". It takes an order that is already
 * decided (a shuffle, usually) and moves as little as it must.
 */

import { normaliseArtistName } from "./track-filter.js";

/** A binary min-heap on `before`; entries are checked for staleness by the caller. */
class Heap<E> {
  private readonly data: E[] = [];
  constructor(private readonly before: (a: E, b: E) => boolean) {}
  get size(): number {
    return this.data.length;
  }
  peek(): E | undefined {
    return this.data[0];
  }
  push(entry: E): void {
    const data = this.data;
    let i = data.length;
    data.push(entry);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.before(entry, data[parent]!)) break;
      data[i] = data[parent]!;
      i = parent;
    }
    data[i] = entry;
  }
  pop(): E | undefined {
    const data = this.data;
    const top = data[0];
    const end = data.pop();
    if (end !== undefined && data.length > 0) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= data.length) break;
        if (child + 1 < data.length && this.before(data[child + 1]!, data[child]!)) child += 1;
        if (!this.before(data[child]!, end)) break;
        data[i] = data[child]!;
        i = child;
      }
      data[i] = end;
    }
    return top;
  }
}

/**
 * `items` with no key twice in a row where that can be done, otherwise
 * changing the order as little as it can: the next item is the first left with
 * another key, unless one key has so many left that they must go now.
 *
 * Each key keeps a queue of its positions in the input. Two heaps give, in
 * log time, the earliest item left of any key (each key's head) and the key
 * with most items left. At most one key can have more than half of what is
 * left, so "the key that must go now" is the top of the second heap or none.
 */
export function keepApart<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const positions = new Map<string, number[]>();
  const keys = items.map((item, at) => {
    const key = keyOf(item);
    const list = positions.get(key);
    if (list) list.push(at);
    else positions.set(key, [at]);
    return key;
  });
  const next = new Map<string, number>(); // index into the key's positions
  const remaining = new Map<string, number>();
  const heads = new Heap<{ at: number; key: string }>((a, b) => a.at < b.at);
  const biggest = new Heap<{ count: number; key: string }>((a, b) => a.count > b.count);
  for (const [key, list] of positions) {
    next.set(key, 0);
    remaining.set(key, list.length);
    heads.push({ at: list[0]!, key });
    biggest.push({ count: list.length, key });
  }
  const headOf = (key: string): number | undefined => positions.get(key)![next.get(key)!];
  const out: T[] = [];
  let last: string | undefined;
  for (let left = items.length; left > 0; left -= 1) {
    while (biggest.peek() && biggest.peek()!.count !== remaining.get(biggest.peek()!.key)) biggest.pop();
    const top = biggest.peek();
    let chosen: string;
    if (top && top.key !== last && top.count * 2 > left) {
      chosen = top.key;
    } else {
      // the earliest item left that is not of `last`, else the earliest of all
      while (heads.peek() && heads.peek()!.at !== headOf(heads.peek()!.key)) heads.pop();
      const first = heads.pop()!;
      if (first.key !== last) {
        heads.push(first);
        chosen = first.key;
      } else {
        while (heads.peek() && heads.peek()!.at !== headOf(heads.peek()!.key)) heads.pop();
        const second = heads.peek();
        heads.push(first);
        chosen = second ? second.key : first.key;
      }
    }
    const index = next.get(chosen)!;
    const at = positions.get(chosen)![index]!;
    next.set(chosen, index + 1);
    remaining.set(chosen, remaining.get(chosen)! - 1);
    const following = headOf(chosen);
    if (following !== undefined) heads.push({ at: following, key: chosen });
    if (remaining.get(chosen)! > 0) biggest.push({ count: remaining.get(chosen)!, key: chosen });
    last = keys[at];
    out.push(items[at]!);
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
