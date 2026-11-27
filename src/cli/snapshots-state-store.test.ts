import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { emptyState } from "../snapshots/state.js";
import { tryAcquireLock } from "./file-lock.js";
import { fileSnapshotStore } from "./snapshot-store.js";
import { fileSnapshotsLock, fileSnapshotsState, forgetSnapshots, runForget } from "./snapshots-state-store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "crosstune-snapshots-state-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("fileSnapshotsState", () => {
  it("is the empty state with no file, and writes nothing to find that out", () => {
    expect(fileSnapshotsState(dir).load()).toEqual(emptyState());
    expect(existsSync(join(dir, "snapshots-state.json"))).toBe(false);
  });

  it("reads anything unreadable as the empty state", () => {
    writeFileSync(join(dir, "snapshots-state.json"), "{ broken");
    expect(fileSnapshotsState(dir).load()).toEqual(emptyState());
    writeFileSync(join(dir, "snapshots-state.json"), "[1]");
    expect(fileSnapshotsState(dir).load()).toEqual(emptyState());
  });

  it("changes the state atomically, owner-only, re-reading inside the lock", () => {
    const store = fileSnapshotsState(dir);
    const next = store.update((state) => ({ ...state, lastRunAt: "2026-03-01T05:00:00.000Z" }));
    expect(next.lastRunAt).toBe("2026-03-01T05:00:00.000Z");
    // Another process wrote meanwhile: the change is applied to what the file holds now.
    store.update((state) => {
      writeFileSync(join(dir, "snapshots-state.json"), JSON.stringify({ ...state, seen: { "spotify:p1": "2026-03-01T05:00:00.000Z" } }));
      return state;
    });
    expect(store.update((state) => ({ ...state, pendingEmpty: { k: "2026-03-01T05:00:00.000Z" } })).seen).toEqual({ "spotify:p1": "2026-03-01T05:00:00.000Z" });
    expect(fileSnapshotsState(dir).load().pendingEmpty).toEqual({ k: "2026-03-01T05:00:00.000Z" });
    expect(statSync(join(dir, "snapshots-state.json")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(dir, "snapshots-state.json"), "utf8")).lastRunAt).toBe("2026-03-01T05:00:00.000Z");
  });

  it("writes nothing when the change changes nothing", () => {
    const store = fileSnapshotsState(dir);
    store.update((state) => state);
    expect(existsSync(join(dir, "snapshots-state.json"))).toBe(false);
  });

  it("refuses to change the state while another process holds its lock for long", () => {
    const held = tryAcquireLock(join(dir, "snapshots-state.json.lock"));
    expect(() => fileSnapshotsState(dir, { waitMs: 0 }).update((s) => ({ ...s, lastRunAt: "x" }))).toThrow(/another crosstune process/);
    held?.release();
  });
});

describe("fileSnapshotsLock", () => {
  it("lets one capture at a time hold it", () => {
    const first = fileSnapshotsLock(dir)();
    expect(first).toBeDefined();
    expect(fileSnapshotsLock(dir)()).toBeUndefined();
    first?.release();
    const again = fileSnapshotsLock(dir)();
    expect(again).toBeDefined();
    again?.release();
  });
});

describe("forgetSnapshots", () => {
  it("removes a service's snapshot files and its part of the state, and no other's", () => {
    const store = fileSnapshotStore(dir);
    const history = (service: "spotify" | "tidal") => ({ key: { service, kind: "playlist" as const, id: `${service}:p1` }, versions: [{ at: "2026-03-01T05:00:00.000Z", name: "Mix", ids: [] }], songs: {} });
    store.save(history("spotify"));
    store.save(history("tidal"));
    const run = { at: "2026-03-01T05:00:00.000Z", ok: true, read: 1, changed: 0, deleted: 0, failed: 0 };
    fileSnapshotsState(dir).update((s) => ({ ...s, services: { spotify: run, tidal: run }, seen: { "spotify:p1": "2026-03-01T05:00:00.000Z", "tidal:p1": "2026-03-01T05:00:00.000Z" } }));
    forgetSnapshots(dir, "spotify");
    expect(store.keys().map((k) => k.service)).toEqual(["tidal"]);
    const state = fileSnapshotsState(dir).load();
    expect(Object.keys(state.services)).toEqual(["tidal"]);
    expect(state.seen).toEqual({ "tidal:p1": "2026-03-01T05:00:00.000Z" });
    forgetSnapshots(dir);
    expect(store.keys()).toEqual([]);
    expect(fileSnapshotsState(dir).load().services).toEqual({});
  });
});

describe("forgetting while a capture runs", () => {
  const history = { key: { service: "spotify" as const, kind: "playlist" as const, id: "spotify:p1" }, versions: [{ at: "2026-03-01T05:00:00.000Z", name: "Mix", ids: [] }, { at: "2026-03-02T05:00:00.000Z", name: "Mix", ids: ["spotify:t"] }], songs: {} };

  it("refuses, and removes nothing, when a capture holds the lock for longer than it waits", () => {
    const store = fileSnapshotStore(dir);
    store.save(history);
    const held = fileSnapshotsLock(dir)();
    expect(() => forgetSnapshots(dir, "spotify")).toThrow("A capture is running; try again in a moment.");
    expect(store.keys()).toHaveLength(1);
    held?.release();
    forgetSnapshots(dir, "spotify");
    expect(store.keys()).toEqual([]);
    // The lock is let go afterwards.
    expect(fileSnapshotsLock(dir)()).toBeDefined();
  });

  it("snapshots forget says what it would remove, and removes it only with --yes", () => {
    const store = fileSnapshotStore(dir);
    store.save(history);
    store.save({ ...history, key: { ...history.key, id: "spotify:p2" } });
    const preview = runForget(dir, false);
    expect(preview).toBe("2 lists and 4 versions would be removed. Pass --yes to remove them.");
    expect(store.keys()).toHaveLength(2);
    expect(runForget(dir, true)).toBe("Every snapshot was removed.");
    expect(store.keys()).toEqual([]);
    expect(runForget(dir, false)).toBe("Nothing is kept.");
  });

  it("does not wait for the lock", () => {
    const held = fileSnapshotsLock(dir)();
    const began = Date.now();
    expect(() => forgetSnapshots(dir)).toThrow("A capture is running");
    expect(Date.now() - began).toBeLessThan(1_000);
    held?.release();
  });
});
