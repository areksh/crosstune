import { describe, expect, it } from "vitest";
import type { TrackId } from "../../services/ids.js";
import type { Track } from "../../web/api.js";
import {
  artistShuffleOrder, clearUpcoming, current, moveUpcoming, next, previous, queueItemOf,
  removeCurrent, removeUpcoming, setRepeat, setShuffle, startQueue, upcoming,
  type QueueItem, type QueueState,
} from "./queue.js";

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function item(n: number, artist: string): QueueItem {
  return { id: `qobuz:${n}` as TrackId, title: `T${n}`, artist, artistKey: "name:" + artist.toLowerCase() };
}
// A x3 (0-2), B x2 (3-4), C x1 (5)
const ITEMS = [item(0, "A"), item(1, "A"), item(2, "A"), item(3, "B"), item(4, "B"), item(5, "C")];
const keysOf = (s: QueueState) => s.order.map((i) => s.items[i]?.artistKey);

function contiguous(keys: (string | undefined)[]): boolean {
  const seen = new Set<string | undefined>();
  keys.forEach((k, i) => {
    if (i > 0 && keys[i - 1] !== k) {
      if (seen.has(k)) throw new Error("not contiguous");
    }
    seen.add(k);
  });
  return true;
}

describe("queueItemOf", () => {
  const base = { id: "qobuz:9" as TrackId, title: "S" } as Track;
  it("keys by artist id, then name, then id", () => {
    expect(queueItemOf({ ...base, artistId: "qobuz:7" as never, artist: "X" }).artistKey).toBe("qobuz:7");
    expect(queueItemOf({ ...base, artist: "The X" }).artistKey).toBe("name:the x");
    expect(queueItemOf(base).artistKey).toBe("id:qobuz:9");
  });
  it("carries the display fields", () => {
    expect(queueItemOf({ ...base, album: "Al", image: "u", duration: 5 })).toMatchObject({
      title: "S", album: "Al", image: "u", duration: 5,
    });
  });
});

describe("startQueue", () => {
  it("off: list order, positioned at the started song", () => {
    const s = startQueue(ITEMS, 2, "off", "off", mulberry32(1));
    expect(s.order).toEqual([0, 1, 2, 3, 4, 5]);
    expect(current(s)?.title).toBe("T2");
    expect(upcoming(s).map((i) => i.title)).toEqual(["T3", "T4", "T5"]);
  });
  it("songs: the started song first, the others a permutation", () => {
    const s = startQueue(ITEMS, 3, "songs", "off", mulberry32(2));
    expect(s.at).toBe(0);
    expect(s.order[0]).toBe(3);
    expect([...s.order].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it("artists: contiguous, differs across seeds", () => {
    const orders = new Set<string>();
    for (let seed = 1; seed <= 10; seed++) {
      const s = startQueue(ITEMS, 0, "artists", "off", mulberry32(seed));
      expect(contiguous(keysOf(s))).toBe(true);
      expect([...s.order].sort()).toEqual([0, 1, 2, 3, 4, 5]);
      orders.add(s.order.join());
    }
    expect(orders.size).toBeGreaterThan(1);
  });
  it("artists: the started song's artist plays first, starting with it", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const s = startQueue(ITEMS, 4, "artists", "off", mulberry32(seed));
      expect(s.order[0]).toBe(4);
      expect(s.order[1]).toBe(3);
      expect(contiguous(keysOf(s))).toBe(true);
    }
  });
  it("an empty list gives an empty state", () => {
    const s = startQueue([], 0, "songs", "off", mulberry32(1));
    expect(s.at).toBe(-1);
    expect(current(s)).toBeUndefined();
    expect(upcoming(s)).toEqual([]);
  });
  it("does not mutate its input", () => {
    const copy = structuredClone(ITEMS);
    startQueue(ITEMS, 1, "songs", "off", mulberry32(3));
    expect(ITEMS).toEqual(copy);
  });
});

describe("artistShuffleOrder", () => {
  it("groups by artistKey, all present", () => {
    const o = artistShuffleOrder([0, 1, 2, 3, 4, 5], ITEMS, mulberry32(5));
    expect([...o].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(contiguous(o.map((i) => ITEMS[i]?.artistKey))).toBe(true);
  });
});

describe("next and previous", () => {
  it("steps along the order", () => {
    const s = startQueue(ITEMS, 0, "off", "off", mulberry32(1));
    expect(next(s, mulberry32(1))?.at).toBe(1);
  });
  it("end, repeat off: undefined", () => {
    const s = startQueue(ITEMS, 5, "off", "off", mulberry32(1));
    expect(next(s, mulberry32(1))).toBeUndefined();
  });
  it("end, repeat queue: a new round at 0, artists reshuffled and contiguous", () => {
    let s = startQueue(ITEMS, 0, "artists", "queue", mulberry32(4));
    for (let i = 0; i < 5; i++) s = next(s, mulberry32(i)) as QueueState;
    expect(s.at).toBe(5);
    const n = next(s, mulberry32(99));
    expect(n?.at).toBe(0);
    expect([...(n?.order ?? [])].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(contiguous(keysOf(n as QueueState))).toBe(true);
  });
  it("repeat one: the same place", () => {
    const s = startQueue(ITEMS, 2, "off", "one", mulberry32(1));
    expect(next(s, mulberry32(1))?.at).toBe(s.at);
  });
  it("previous stays on the first", () => {
    const s = startQueue(ITEMS, 0, "songs", "off", mulberry32(1));
    expect(previous(s).at).toBe(0);
    expect(previous({ ...s, at: 2 }).at).toBe(1);
  });
});

describe("setShuffle and setRepeat", () => {
  it("keeps the current song", () => {
    const s = startQueue(ITEMS, 2, "off", "off", mulberry32(1));
    for (const mode of ["songs", "artists", "off"] as const) {
      expect(current(setShuffle(s, mode, mulberry32(7)))).toEqual(current(s));
    }
  });
  it("off restores list order after the current song", () => {
    const s = startQueue(ITEMS, 2, "songs", "off", mulberry32(1));
    const off = setShuffle(s, "off", mulberry32(1));
    expect(upcoming(off).map((i) => i.title)).toEqual(["T3", "T4", "T5"]);
  });
  it("artists after the current song keeps its artist next", () => {
    const s = startQueue(ITEMS, 1, "off", "off", mulberry32(1));
    const a = setShuffle(s, "artists", mulberry32(3));
    expect(a.shuffle).toBe("artists");
    expect(contiguous(keysOf(a))).toBe(true);
  });
  it("setRepeat sets repeat", () => {
    expect(setRepeat(startQueue(ITEMS, 0, "off", "off", mulberry32(1)), "one").repeat).toBe("one");
  });
});

describe("editing the upcoming songs", () => {
  const s0 = startQueue(ITEMS, 0, "off", "off", mulberry32(1));
  const titles = (s: QueueState) => upcoming(s).map((i) => i.title);

  it("moves", () => {
    expect(titles(moveUpcoming(s0, 0, 2))).toEqual(["T2", "T3", "T1", "T4", "T5"].slice(0, 0).concat(["T2", "T3", "T1", "T4", "T5"]));
    expect(moveUpcoming(s0, 9, 0)).toBe(s0);
  });
  it("removes one", () => {
    const s = removeUpcoming(s0, 1);
    expect(titles(s)).toEqual(["T1", "T3", "T4", "T5"]);
    expect(s.items).toHaveLength(5);
    expect(current(s)?.title).toBe("T0");
  });
  it("clears upcoming but keeps the current song and the played ones", () => {
    const s = clearUpcoming({ ...s0, at: 2 });
    expect(upcoming(s)).toEqual([]);
    expect(current(s)?.title).toBe("T2");
    expect(s.items.map((i) => i.title)).toEqual(["T0", "T1", "T2"]);
  });
  it("removeCurrent moves to the next song", () => {
    const s = removeCurrent({ ...s0, at: 1 }, mulberry32(1));
    expect(current(s)?.title).toBe("T2");
    expect(s.items).toHaveLength(5);
  });
  it("removeCurrent on the last song, repeat off: empty, no throw", () => {
    const s = removeCurrent({ ...s0, at: 5 }, mulberry32(1));
    expect(s.at).toBe(-1);
    expect(current(s)).toBeUndefined();
  });
  it("removeCurrent on the last song, repeat queue: wraps", () => {
    const s = removeCurrent({ ...s0, at: 5, repeat: "queue" }, mulberry32(1));
    expect(s.at).toBe(0);
    expect(current(s)?.title).toBe("T0");
  });
  it("removeCurrent on a single song and on an empty queue", () => {
    const one = startQueue([ITEMS[0] as QueueItem], 0, "off", "queue", mulberry32(1));
    expect(removeCurrent(one, mulberry32(1)).at).toBe(-1);
    const empty = startQueue([], 0, "off", "off", mulberry32(1));
    expect(removeCurrent(empty, mulberry32(1)).at).toBe(-1);
  });
});
