import { describe, expect, it } from "vitest";

import { emptyState, isDue, readSnapshotsState, withoutService } from "./state.js";

const SCHEDULE = { every: "day", at: "04:30" } as const;

describe("the snapshots state", () => {
  it("reads leniently: anything unusable is the empty state", () => {
    for (const raw of [undefined, null, 5, "x", [], { seen: 5 }]) {
      expect(readSnapshotsState(raw)).toEqual(emptyState());
    }
  });

  it("keeps what is usable and drops the rest", () => {
    const raw = {
      lastRunAt: "2026-03-01T05:00:00.000Z",
      services: {
        spotify: { at: "2026-03-01T05:00:00.000Z", ok: true, read: 3, changed: 1, deleted: 0, failed: 0 },
        tidal: { at: 5, ok: true },
        nowhere: { at: "x", ok: true, read: 0, changed: 0, deleted: 0, failed: 0 },
        qobuz: { at: "2026-03-01T05:00:00.000Z", ok: false, read: 0, changed: 0, deleted: 0, failed: 0, error: "down" },
      },
      seen: { "spotify:p1": "2026-03-01T05:00:00.000Z", "spotify:p2": 5, "spotify:p3": "not a time", __proto__: "2026-03-01T05:00:00.000Z" },
      pendingEmpty: { "spotify:playlist:spotify:p1": "2026-03-01T05:00:00.000Z", other: 3 },
    };
    const state = readSnapshotsState(JSON.parse(JSON.stringify(raw)));
    expect(state.lastRunAt).toBe("2026-03-01T05:00:00.000Z");
    expect(Object.keys(state.services).sort()).toEqual(["qobuz", "spotify"]);
    expect(state.services.qobuz?.error).toBe("down");
    expect(state.seen).toEqual({ "spotify:p1": "2026-03-01T05:00:00.000Z" });
    expect(state.pendingEmpty).toEqual({ "spotify:playlist:spotify:p1": "2026-03-01T05:00:00.000Z" });
  });

  it("is due when it never ran, and then at the first slot after the last run", () => {
    expect(isDue(undefined, SCHEDULE, new Date(2026, 2, 1, 5, 0))).toBe(true);
    const last = new Date(2026, 2, 1, 5, 0).toISOString();
    expect(isDue(last, SCHEDULE, new Date(2026, 2, 1, 6, 0))).toBe(false);
    expect(isDue(last, SCHEDULE, new Date(2026, 2, 2, 4, 29))).toBe(false);
    expect(isDue(last, SCHEDULE, new Date(2026, 2, 2, 4, 30))).toBe(true);
    // A pass missed while the computer was off runs once when it is back.
    expect(isDue(last, SCHEDULE, new Date(2026, 2, 9, 12, 0))).toBe(true);
  });

  it("is due when the last run is in the future or unreadable", () => {
    expect(isDue("not a date", SCHEDULE, new Date(2026, 2, 1, 5, 0))).toBe(true);
    expect(isDue(new Date(2026, 5, 1).toISOString(), SCHEDULE, new Date(2026, 2, 1, 5, 0))).toBe(true);
  });

  it("drops a service's part of the state, and no other", () => {
    const run = { at: "2026-03-01T05:00:00.000Z", ok: true, read: 1, changed: 0, deleted: 0, failed: 0 };
    const state = {
      lastRunAt: "2026-03-01T05:00:00.000Z",
      services: { spotify: run, tidal: run },
      seen: { "spotify:p1": "2026-03-01T05:00:00.000Z", "tidal:p1": "2026-03-01T05:00:00.000Z" },
      pendingEmpty: { "spotify:playlist:spotify:p1": "x", "tidal:playlist:tidal:p1": "y" },
    };
    expect(withoutService(state, "spotify")).toEqual({
      lastRunAt: "2026-03-01T05:00:00.000Z",
      services: { tidal: run },
      seen: { "tidal:p1": "2026-03-01T05:00:00.000Z" },
      pendingEmpty: { "tidal:playlist:tidal:p1": "y" },
    });
  });

  it("keeps a service's account and large-absence time, and the retry time and failures", () => {
    const state = readSnapshotsState({
      retryAt: "2026-03-01T05:15:00.000Z",
      failures: 2,
      services: { spotify: { at: "2026-03-01T05:00:00.000Z", ok: true, read: 1, changed: 0, deleted: 0, failed: 0, account: "spotify:me", largeAbsenceSince: "2026-02-20T05:00:00.000Z" } },
    });
    expect(state.retryAt).toBe("2026-03-01T05:15:00.000Z");
    expect(state.failures).toBe(2);
    expect(state.services.spotify).toMatchObject({ account: "spotify:me", largeAbsenceSince: "2026-02-20T05:00:00.000Z" });
    expect(readSnapshotsState({ retryAt: 5, failures: -1, services: {} })).toEqual(emptyState());
  });
});
