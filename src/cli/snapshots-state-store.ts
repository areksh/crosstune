/**
 * What the scheduled capture keeps besides the versions themselves:
 * `snapshots-state.json` (owner-only, read leniently, changed only through an
 * atomic update under a lock, as `notify-state.json` is) and the lock that
 * lets one capture at a time run across processes.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { ServiceName } from "../services/names.js";
import { SERVICES } from "../services/names.js";
import { readSnapshotsState, withoutService, type SnapshotsState } from "../snapshots/state.js";
import { configDir } from "./config-dir.js";
import { pauseSync, tryAcquireLock, withLockSync, type SyncLockOptions } from "./file-lock.js";
import { fileSnapshotStore } from "./snapshot-store.js";

export interface SnapshotsStateStore {
  load(): SnapshotsState;
  update(change: (state: SnapshotsState) => SnapshotsState): SnapshotsState;
}

/**
 * `update` re-reads the file inside a lock file and writes the change, so two
 * processes cannot both act on what they read before the other wrote. Nothing
 * is written when the change leaves the state as it was.
 */
export function fileSnapshotsState(dir: string = configDir(), lockOptions: SyncLockOptions = {}): SnapshotsStateStore {
  const path = join(dir, "snapshots-state.json");
  const load = (): SnapshotsState => {
    try {
      return readSnapshotsState(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      return readSnapshotsState(undefined);
    }
  };
  return {
    load,
    update: (change) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      return withLockSync(
        `${path}.lock`,
        () => {
          const current = load();
          const next = change(structuredClone(current));
          if (JSON.stringify(next) !== JSON.stringify(current)) {
            const temporary = `${path}.${process.pid}.tmp`;
            writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
            renameSync(temporary, path);
          }
          return next;
        },
        lockOptions,
      );
    },
  };
}

/** Takes the capture lock: undefined while another process (or this one) holds it. */
export function fileSnapshotsLock(dir: string = configDir()): () => { release(): void } | undefined {
  return () => tryAcquireLock(join(dir, "snapshots.lock"));
}

/**
 * Remove the snapshots of one service (a forgotten account), or of all, and the
 * state that goes with them, once no capture is running.
 *
 * @throws {Error} when a capture still holds the lock after `waitMs` (default 5 seconds).
 */
export function forgetSnapshots(dir: string, service?: ServiceName, options: { waitMs?: number } = {}): void {
  const { waitMs = 5_000 } = options;
  const path = join(dir, "snapshots.lock");
  let lock = tryAcquireLock(path);
  for (let waited = 0; lock === undefined && waited < waitMs; waited += 25) {
    pauseSync(25);
    lock = tryAcquireLock(path);
  }
  if (lock === undefined) {
    throw new Error("A capture is running; try again in a moment.");
  }
  try {
    const store = fileSnapshotStore(dir);
    const state = fileSnapshotsState(dir);
    for (const name of service === undefined ? SERVICES : [service]) {
      store.removeService(name);
      state.update((current) => withoutService(current, name));
    }
  } finally {
    lock.release();
  }
}

/**
 * `snapshots forget`: what it would remove, or, with `yes`, remove everything.
 *
 * @returns the line to print.
 */
export function runForget(dir: string, yes: boolean): string {
  const store = fileSnapshotStore(dir);
  let lists = 0;
  let versions = 0;
  for (const key of store.keys()) {
    try {
      versions += store.load(key)?.versions.length ?? 0;
      lists += 1;
    } catch {
      lists += 1;
    }
  }
  if (!yes) {
    return lists === 0 ? "Nothing is kept." : `${lists} list${lists === 1 ? "" : "s"} and ${versions} version${versions === 1 ? "" : "s"} would be removed. Pass --yes to remove them.`;
  }
  forgetSnapshots(dir);
  return "Every snapshot was removed.";
}
