/** What the scheduled upkeep remembers between passes: `upkeep-state.json`, owner-only, written whole. */

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { UpkeepState } from "../backup/model.js";
import { configDir } from "./config-dir.js";
import { withLockSync, type SyncLockOptions } from "./file-lock.js";

export interface UpkeepStateStore {
  load(): UpkeepState;
  save(state: UpkeepState): void;
  /**
   * Re-read the file under a lock file and write `change` of it (nothing, when
   * it changes nothing), so a pass's heartbeat never undoes a backup's state.
   */
  update(change: (state: UpkeepState) => UpkeepState): UpkeepState;
}

export function fileUpkeepState(dir: string = configDir(), lockOptions: SyncLockOptions = {}): UpkeepStateStore {
  const path = join(dir, "upkeep-state.json");
  const store: UpkeepStateStore = {
    load: () => {
      try {
        const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
        return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as UpkeepState) : {};
      } catch {
        return {};
      }
    },
    save: (state) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.tmp`;
      try {
        writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
        renameSync(temporary, path);
      } catch (error) {
        try {
          unlinkSync(temporary);
        } catch {
          // Never written, or already gone.
        }
        throw error;
      }
    },
    update: (change) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      return withLockSync(
        `${path}.lock`,
        () => {
          const current = store.load();
          const next = change(current);
          if (JSON.stringify(next) !== JSON.stringify(current)) {
            store.save(next);
          }
          return next;
        },
        lockOptions,
      );
    },
  };
  return store;
}
