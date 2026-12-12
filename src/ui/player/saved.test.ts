import { describe, expect, it } from "vitest";
import type { TrackId } from "../../services/ids.js";
import { startQueue, type QueueItem } from "./queue.js";
import { fromSaved, toSaved } from "./saved.js";

const items: QueueItem[] = [0, 1, 2].map((n) => ({
  id: `qobuz:${n}` as TrackId, title: `T${n}`, artist: "A", artistKey: "name:a", duration: 100,
}));
const state = startQueue(items, 1, "songs", "queue", () => 0.3);
const NOW = 1_000_000_000_000;
const HOUR = 3_600_000;

describe("saved player", () => {
  it("round trips through JSON", () => {
    const saved = toSaved(state, 42.5, true, NOW);
    const back = fromSaved(JSON.parse(JSON.stringify(saved)), NOW + HOUR);
    expect(back).toEqual(saved);
  });
  it("rejects another version", () => {
    expect(fromSaved({ ...toSaved(state, 0, false, NOW), version: 2 }, NOW)).toBeUndefined();
  });
  it("rejects an at out of range", () => {
    for (const at of [3, -1, 1.5]) {
      const bad = toSaved({ ...state, at }, 0, false, NOW);
      expect(fromSaved(bad, NOW)).toBeUndefined();
    }
  });
  it("rejects an order that is not a permutation", () => {
    expect(fromSaved(toSaved({ ...state, order: [0, 0, 1] }, 0, false, NOW), NOW)).toBeUndefined();
    expect(fromSaved(toSaved({ ...state, order: [0, 1, 7] }, 0, false, NOW), NOW)).toBeUndefined();
  });
  it("rejects one saved 13 hours ago, accepts 11", () => {
    const saved = toSaved(state, 0, false, NOW);
    expect(fromSaved(saved, NOW + 13 * HOUR)).toBeUndefined();
    expect(fromSaved(saved, NOW + 11 * HOUR)).toBeDefined();
  });
  it("rejects garbage", () => {
    for (const raw of [null, 5, "x", [], {}, { version: 1 }]) expect(fromSaved(raw, NOW)).toBeUndefined();
  });
  it("round trips an empty queue", () => {
    const empty = startQueue([], 0, "off", "off", () => 0);
    expect(fromSaved(toSaved(empty, 0, false, NOW), NOW)?.state.at).toBe(-1);
  });
});
