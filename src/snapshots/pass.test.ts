import { describe, expect, it, vi } from "vitest";

import type { HistoryEntry } from "../features/history.js";
import type { PlaylistId } from "../services/ids.js";
import { readHistoryEntriesStrict } from "../cli/history-store.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClient, memoryStore, playlist, track, type FakeClient, type MemoryStore } from "./capture.test-support.js";
import { captureNow, runSnapshots, type SnapshotsDeps, type SnapshotsMemo } from "./pass.js";
import type { SnapshotsConfig } from "./settings.js";
import { emptyState, type SnapshotsState } from "./state.js";

const CONFIG: SnapshotsConfig = { schedule: { every: "day", at: "04:30" } };
const day = (n: number, hour = 5): Date => new Date(2026, 2, n, hour, 0, 0);
const P1 = { service: "spotify", kind: "playlist", id: "spotify:p1" } as const;
const P2 = { ...P1, id: "spotify:p2" } as const;

interface Rig {
  deps: SnapshotsDeps;
  client: FakeClient;
  store: MemoryStore;
  memo: SnapshotsMemo;
  warnings: string[];
  entries: HistoryEntry[];
  state: { current: SnapshotsState };
  clock: { now: Date };
  config: { current: SnapshotsConfig | undefined };
  lockBusy: { value: boolean };
  historyReads: { n: number };
}

function rig(): Rig {
  const client = fakeClient("spotify");
  client.playlists = [playlist("spotify", 1), playlist("spotify", 2), playlist("spotify", 9, { ownerId: "spotify:other" as never })];
  client.tracks["spotify:p1"] = [track("spotify", 1), track("spotify", 2)];
  client.tracks["spotify:p2"] = [track("spotify", 3)];
  client.tracks["spotify:p9"] = [track("spotify", 4)];
  const store = memoryStore();
  const state = { current: emptyState() };
  const clock = { now: day(1) };
  const config: Rig["config"] = { current: CONFIG };
  const lockBusy = { value: false };
  const historyReads = { n: 0 };
  const warnings: string[] = [];
  const entries: HistoryEntry[] = [];
  const deps: SnapshotsDeps = {
    config: () => ({ ...(config.current !== undefined && { config: config.current }), problems: [] }),
    state: {
      load: () => structuredClone(state.current),
      update: (change) => (state.current = change(structuredClone(state.current))),
    },
    store,
    services: async () => [client],
    history: () => {
      historyReads.n += 1;
      return entries;
    },
    lock: () => (lockBusy.value ? undefined : { release: () => undefined }),
    now: () => clock.now,
    warn: (line) => warnings.push(line),
  };
  return { deps, client, store, memo: {}, warnings, entries, state, clock, config, lockBusy, historyReads };
}

const versions = (r: Rig, key: typeof P1): number => r.store.load(key)?.versions.length ?? 0;

describe("runSnapshots with a keep from the settings", () => {
  it("thins what it saves by the keep the deps name, read at each save", async () => {
    const r = rig();
    await runSnapshots(r.deps, undefined, r.memo);
    expect(versions(r, P1)).toBe(1);
    // Day 3: the playlist changes. With the default keep both versions stay (as below); with one day, only the newest.
    r.clock.now = day(3);
    r.client.tracks["spotify:p1"] = [track("spotify", 1), track("spotify", 2), track("spotify", 5)];
    const keep = vi.fn(() => ({ allDays: 1, dailyDays: 1, weeklyDays: 1 }));
    await runSnapshots({ ...r.deps, keep }, undefined, r.memo);
    expect(keep).toHaveBeenCalled();
    expect(versions(r, P1)).toBe(1);
  });
});

describe("runSnapshots over many days", () => {
  it("follows a library day by day", async () => {
    const r = rig();
    const pass = async (at: Date, status?: string) => {
      r.clock.now = at;
      return await runSnapshots(r.deps, status, r.memo);
    };

    // Day 1: the first capture.
    const first = await pass(day(1));
    expect(first).toMatchObject({ ran: true, outside: [] });
    expect(r.store.keys().filter((k) => k.kind === "playlist").map((k) => k.id).sort()).toEqual(["spotify:p1", "spotify:p2"]);
    expect(r.store.keys().filter((k) => k.kind !== "playlist")).toHaveLength(3);
    expect(r.state.current.lastRunAt).toBe(day(1).toISOString());
    expect(r.state.current.services.spotify).toMatchObject({ ok: true, read: 5, changed: 5, deleted: 0, failed: 0, at: day(1).toISOString() });
    expect(r.historyReads.n).toBe(0);

    // Day 1, an hour later: not due, nothing read.
    const reads = r.client.calls.length;
    expect((await pass(day(1, 6))).ran).toBe(false);
    expect(r.client.calls.length).toBe(reads);

    // Day 2: read, nothing changed, nothing written.
    const saves = r.store.saves;
    const second = await pass(day(2));
    expect(second).toMatchObject({ ran: true, outside: [] });
    expect(r.client.calls.length).toBeGreaterThan(reads);
    expect(r.store.saves).toBe(saves);

    // Day 3: a change in the app, no History entry.
    r.client.tracks["spotify:p1"] = [track("spotify", 1), track("spotify", 2), track("spotify", 5)];
    const third = await pass(day(3));
    expect(versions(r, P1)).toBe(2);
    expect(third.outside).toEqual([{ key: P1, name: "Playlist 1" }]);

    // Day 4: a change crosstune made (a History entry in between).
    r.client.tracks["spotify:p2"] = [track("spotify", 3), track("spotify", 6)];
    r.entries.push({
      id: "aaaa1111",
      at: day(3, 12).toISOString(),
      tool: "jobs",
      source: "cli",
      label: "x",
      ops: [{ kind: "add-tracks", playlistId: "spotify:p2" as PlaylistId, entries: [] }],
    });
    const fourth = await pass(day(4));
    expect(versions(r, P2)).toBe(2);
    expect(fourth.outside).toEqual([]);
    expect(r.historyReads.n).toBe(2);

    // Day 5: one list cannot be read; the others are stored.
    r.client.failTracksOf.add("spotify:p1");
    r.client.tracks["spotify:p2"] = [track("spotify", 3)];
    const fifth = await pass(day(5));
    expect(versions(r, P1)).toBe(2);
    expect(versions(r, P2)).toBe(3);
    expect(fifth.outcomes[0]?.failed.map((f) => f.key)).toEqual([P1]);
    expect(r.state.current.services.spotify).toMatchObject({ ok: true, failed: 1 });
    r.client.failTracksOf.clear();

    // Day 6: the call for the playlists fails: nothing stored, nothing marked.
    r.client.failPlaylists = true;
    const savesBefore = r.store.saves;
    const sixth = await pass(day(6));
    expect(sixth.outcomes[0]).toMatchObject({ ok: false, error: "playlists are down" });
    expect(r.store.saves).toBe(savesBefore);
    expect(r.state.current.services.spotify).toMatchObject({ ok: false, error: "playlists are down" });
    expect(r.state.current.seen).toEqual({});
    r.client.failPlaylists = false;

    // Day 7: a playlist reads empty: held back.
    r.client.tracks["spotify:p1"] = [];
    const seventh = await pass(day(7));
    expect(versions(r, P1)).toBe(2);
    expect(Object.keys(r.state.current.pendingEmpty)).toEqual(["spotify:playlist:spotify:p1"]);
    expect(seventh.outside).toEqual([]);

    // Day 8: empty again: stored (and nobody wrote it through crosstune).
    const eighth = await pass(day(8));
    expect(versions(r, P1)).toBe(3);
    expect(r.state.current.pendingEmpty).toEqual({});
    expect(eighth.outside).toEqual([{ key: P1, name: "Playlist 1" }]);

    // Day 9: a playlist missing from the list: counted, not deleted.
    r.client.playlists = r.client.playlists.filter((p) => p.id !== "spotify:p2");
    await pass(day(9));
    expect(r.state.current.seen).toEqual({ "spotify:p2": day(9).toISOString() });
    expect(versions(r, P2)).toBe(3);

    // Day 10: still missing: deleted.
    const tenth = await pass(day(10));
    expect(r.store.load(P2)!.versions.at(-1)!.deleted).toBe(true);
    expect(r.state.current.seen).toEqual({});
    expect(tenth.outside).toEqual([{ key: P2, name: "Playlist 2", deleted: true }]);
    expect(r.state.current.services.spotify).toMatchObject({ deleted: 1 });

    // Day 11: it is back.
    r.client.playlists.push(playlist("spotify", 2));
    const eleventh = await pass(day(11));
    expect(versions(r, P2)).toBe(5);
    expect(eleventh.outcomes[0]?.changed).toBe(1);
  });

  it("reads nothing at all when snapshots are off", async () => {
    const r = rig();
    r.config.current = undefined;
    const throwing = (): never => {
      throw new Error("must not be touched");
    };
    const deps: SnapshotsDeps = {
      ...r.deps,
      state: { load: throwing, update: throwing },
      store: new Proxy(r.store, { get: throwing }),
      services: throwing,
      history: throwing,
      lock: throwing,
    };
    const result = await runSnapshots(deps, undefined, r.memo);
    expect(result).toEqual({ ran: false, outside: [], outcomes: [] });
    expect(r.warnings).toEqual([]);
  });

  it("leaves a busy pass alone", async () => {
    const r = rig();
    expect((await runSnapshots(r.deps, "busy", r.memo)).ran).toBe(false);
    expect(r.client.calls).toEqual([]);
    expect(r.store.saves).toBe(0);
  });

  it("captures once when two passes overlap in a process", async () => {
    const r = rig();
    const [a, b] = await Promise.all([runSnapshots(r.deps, undefined, r.memo), runSnapshots(r.deps, undefined, r.memo)]);
    expect([a.ran, b.ran].filter(Boolean)).toHaveLength(1);
    expect(r.client.calls.filter((c) => c === "getUserPlaylists")).toHaveLength(1);
  });

  it("skips silently when another process holds the lock", async () => {
    const r = rig();
    r.lockBusy.value = true;
    expect((await runSnapshots(r.deps, undefined, r.memo)).ran).toBe(false);
    expect(r.client.calls).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(await captureNow(r.deps, r.memo)).toBeUndefined();
  });

  it("releases the lock when the capture is done", async () => {
    const r = rig();
    let held = 0;
    r.deps.lock = () => {
      held += 1;
      return { release: () => void (held -= 1) };
    };
    await runSnapshots(r.deps, undefined, r.memo);
    expect(held).toBe(0);
  });

  it("warns and does not throw when a client throws everywhere", async () => {
    const r = rig();
    const boom = (): never => {
      throw new Error("down for maintenance");
    };
    const broken = { ...r.client, account: boom, getUserPlaylists: boom, getPlaylistTracks: boom, getFavoriteTracks: boom, getFavoriteAlbums: boom, getFavoriteArtists: boom };
    r.deps.services = async () => [broken];
    const result = await runSnapshots(r.deps, undefined, r.memo);
    expect(result.outcomes[0]).toMatchObject({ ok: false });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("Spotify");
    expect(r.warnings[0]).toContain("down for maintenance");
    expect(r.state.current.lastRunAt).toBeUndefined();
    expect(r.state.current.services.spotify).toMatchObject({ ok: false });

    // Tried again after a while, but the same breakage is not warned of twice.
    r.clock.now = new Date(day(1).getTime() + 20 * 60_000);
    expect((await runSnapshots(r.deps, undefined, r.memo)).ran).toBe(true);
    expect(r.warnings).toHaveLength(1);
  });

  it("does not try again within 15 minutes of a pass nobody answered", async () => {
    const r = rig();
    r.client.failPlaylists = true;
    await runSnapshots(r.deps, undefined, r.memo);
    r.clock.now = new Date(day(1).getTime() + 5 * 60_000);
    const calls = r.client.calls.length;
    expect((await runSnapshots(r.deps, undefined, r.memo)).ran).toBe(false);
    expect(r.client.calls.length).toBe(calls);
  });

  it("never throws: not for the services, the state, nor the History", async () => {
    const r = rig();
    r.deps.services = async () => {
      throw new Error("no services");
    };
    await expect(runSnapshots(r.deps, undefined, r.memo)).resolves.toMatchObject({ ran: false });
    expect(r.warnings.join("\n")).toContain("no services");

    const s = rig();
    s.deps.state = {
      load: () => {
        throw new Error("state unreadable");
      },
      update: () => emptyState(),
    };
    await expect(runSnapshots(s.deps, undefined, s.memo)).resolves.toMatchObject({ ran: false });
    expect(s.warnings.join("\n")).toContain("state unreadable");

    const h = rig();
    await runSnapshots(h.deps, undefined, h.memo);
    h.client.tracks["spotify:p1"] = [track("spotify", 8)];
    h.clock.now = day(2);
    h.deps.history = () => {
      throw new Error("history unreadable");
    };
    const result = await runSnapshots(h.deps, undefined, h.memo);
    expect(result.ran).toBe(true);
    expect(result.outside).toEqual([]);
    expect(h.warnings.join("\n")).toContain("history unreadable");
  });

  it("captureNow captures whatever the schedule says", async () => {
    const r = rig();
    await runSnapshots(r.deps, undefined, r.memo);
    r.client.tracks["spotify:p1"] = [track("spotify", 8)];
    r.clock.now = day(1, 6);
    const result = await captureNow(r.deps, r.memo);
    expect(result).toMatchObject({ ran: true });
    expect(versions(r, P1)).toBe(2);
    expect(result!.outside).toEqual([{ key: P1, name: "Playlist 1" }]);
  });

  it("keeps the state of services it did not capture", async () => {
    const r = rig();
    r.state.current = { ...emptyState(), services: { tidal: { at: day(1).toISOString(), ok: true, read: 1, changed: 0, deleted: 0, failed: 0 } }, seen: { "tidal:p1": day(1).toISOString() } };
    await runSnapshots(r.deps, undefined, r.memo);
    expect(r.state.current.services.tidal?.read).toBe(1);
    expect(r.state.current.seen).toEqual({ "tidal:p1": day(1).toISOString() });
  });

  it("refuses to mix two accounts' histories when the service is signed in as someone else", async () => {
    const r = rig();
    r.client.accountId = "spotify:me";
    r.client.favTracks = [track("spotify", 1), track("spotify", 2), track("spotify", 3)];
    await runSnapshots(r.deps, undefined, r.memo);
    expect(r.state.current.services.spotify?.account).toBe("spotify:me");
    r.client.accountId = "spotify:bob";
    r.client.playlists = [playlist("spotify", 7, { ownerId: "spotify:bob" as never })];
    r.client.favTracks = [track("spotify", 7), track("spotify", 8)];
    const saves = r.store.saves;
    for (const n of [2, 3]) {
      r.clock.now = day(n);
      const result = await runSnapshots(r.deps, undefined, r.memo);
      expect(result.outside).toEqual([]);
      expect(result.outcomes[0]).toMatchObject({ ok: false });
      expect(result.outcomes[0]!.error).toContain("another Spotify account");
    }
    expect(r.store.saves).toBe(saves);
    expect([...r.store.histories.values()].some((h) => h.versions.some((v) => v.deleted === true))).toBe(false);
    expect(r.state.current.services.spotify?.account).toBe("spotify:me");
    expect(r.warnings.filter((w) => w.includes("another Spotify account"))).toHaveLength(1);
  });

  it("warns once of a note a capture made", async () => {
    const r = rig();
    r.client.playlists = Array.from({ length: 12 }, (_, i) => playlist("spotify", i + 1));
    await runSnapshots(r.deps, undefined, r.memo);
    r.client.playlists = r.client.playlists.slice(0, 3);
    for (const n of [2, 3]) {
      r.clock.now = day(n);
      await runSnapshots(r.deps, undefined, r.memo);
    }
    expect(r.warnings.filter((w) => w.includes("Most of your playlists were not listed"))).toHaveLength(1);
  });

  it("checks again, once it holds the lock, that a capture is still due", async () => {
    const r = rig();
    const services = vi.fn(async () => [r.client]);
    r.deps.services = services;
    // Another process captured between the first look and the lock.
    r.deps.lock = () => {
      r.state.current.lastRunAt = day(1).toISOString();
      return { release: () => undefined };
    };
    const result = await runSnapshots(r.deps, undefined, r.memo);
    expect(result.ran).toBe(false);
    expect(services).not.toHaveBeenCalled();
    expect(r.client.calls).toEqual([]);
  });

  it("keeps the wait after a capture nobody answered in the state, longer after four in a row", async () => {
    const r = rig();
    r.client.failPlaylists = true;
    const t0 = day(1).getTime();
    const process = async (minutes: number) => {
      r.clock.now = new Date(t0 + minutes * 60_000);
      return await runSnapshots(r.deps, undefined, {});
    };
    expect((await process(0)).ran).toBe(true);
    expect(r.state.current).toMatchObject({ retryAt: new Date(t0 + 15 * 60_000).toISOString(), failures: 1 });
    const calls = r.client.calls.length;
    expect((await process(5)).ran).toBe(false);
    expect(r.client.calls.length).toBe(calls);
    expect((await process(16)).ran).toBe(true);
    expect((await process(32)).ran).toBe(true);
    expect((await process(48)).ran).toBe(true);
    expect(r.state.current.failures).toBe(4);
    expect(r.state.current.retryAt).toBe(new Date(t0 + (48 + 360) * 60_000).toISOString());
    expect((await process(48 + 120)).ran).toBe(false);
    expect((await process(48 + 361)).ran).toBe(true);
    r.client.failPlaylists = false;
    expect((await process(48 + 361 + 361)).ran).toBe(true);
    expect(r.state.current.retryAt).toBeUndefined();
    expect(r.state.current.failures).toBeUndefined();
  });

  it("keeps the wait in the state when no service is connected", async () => {
    const r = rig();
    r.deps.services = async () => [];
    await runSnapshots(r.deps, undefined, {});
    expect(r.state.current.retryAt).toBe(new Date(day(1).getTime() + 15 * 60_000).toISOString());
  });

  it("warns again of a note when it comes back after it cleared", async () => {
    const r = rig();
    const all = Array.from({ length: 12 }, (_, i) => playlist("spotify", i + 1));
    r.client.playlists = all;
    await runSnapshots(r.deps, undefined, r.memo);
    const pass = async (n: number, listed: typeof all) => {
      r.client.playlists = listed;
      r.clock.now = day(n);
      await runSnapshots(r.deps, undefined, r.memo);
    };
    await pass(2, all.slice(0, 3));
    await pass(3, all);
    await pass(4, all.slice(0, 3));
    expect(r.warnings.filter((w) => w.includes("Most of your playlists were not listed"))).toHaveLength(2);
  });

  it("is not told by an unreadable History that everything changed outside crosstune: one warning, no mark", async () => {
    const r = rig();
    const folder = mkdtempSync(join(tmpdir(), "crosstune-history-"));
    try {
      r.deps.history = () => readHistoryEntriesStrict(folder);
      await runSnapshots(r.deps, undefined, r.memo);
      r.client.tracks["spotify:p1"] = [track("spotify", 1)];
      r.client.tracks["spotify:p2"] = [track("spotify", 2)];
      r.clock.now = day(2);
      const result = await runSnapshots(r.deps, undefined, r.memo);
      expect(result.outcomes[0]!.changed).toBe(2);
      expect(result.outside).toEqual([]);
      expect([...r.store.histories.values()].some((h) => h.versions.some((v) => v.outside === true))).toBe(false);
      expect(r.warnings.filter((w) => w.includes("could not be worked out"))).toHaveLength(1);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("counts a service refused for another account as having answered: no retry wait, the capture ran", async () => {
    const r = rig();
    await runSnapshots(r.deps, undefined, r.memo);
    r.client.accountId = "spotify:bob";
    r.clock.now = day(2);
    const result = await runSnapshots(r.deps, undefined, {});
    expect(result.ran).toBe(true);
    expect(result.outcomes[0]).toMatchObject({ ok: false, refused: true });
    expect(r.state.current.retryAt).toBeUndefined();
    expect(r.state.current.failures).toBeUndefined();
    expect(r.state.current.lastRunAt).toBe(day(2).toISOString());
    // Not due again the same day, in any process.
    r.clock.now = day(2, 9);
    const calls = r.client.calls.length;
    expect((await runSnapshots(r.deps, undefined, {})).ran).toBe(false);
    expect(r.client.calls.length).toBe(calls);
  });

  it("does not let a retry time far in the future block a capture", async () => {
    const r = rig();
    r.state.current.retryAt = new Date(day(1).getTime() + 10 * 3_600_000).toISOString();
    expect((await runSnapshots(r.deps, undefined, r.memo)).ran).toBe(true);
    r.state.current.retryAt = new Date(day(2).getTime() + 3_600_000).toISOString();
    r.clock.now = day(3);
    expect((await runSnapshots(r.deps, undefined, {})).ran).toBe(true);
  });
});
