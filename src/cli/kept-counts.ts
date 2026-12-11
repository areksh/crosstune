/** What a proposed change of how long things are kept would delete from what is stored now. Reads only. */

import { countThinned, keepOf } from "../snapshots/thin.js";
import type { ListHistory } from "../snapshots/model.js";
import type { Preferences } from "../settings/preferences.js";
import { configDir } from "./config-dir.js";
import { countRunRecordsOlderThan, fileRunLog } from "./job-store.js";
import { fileSnapshotStore } from "./snapshot-store.js";

export interface KeptCounts {
  /** Snapshot versions, across every list, that thinning with the proposed values would remove. */
  versions: number;
  /** Run-log entries older than the proposed days. */
  logEntries: number;
  /** Whole days of the run log that go: from the oldest entry (at most the days kept now) back to the proposed days. */
  logDays: number;
}

const DAY_MS = 86_400_000;

/**
 * A snapshot file that cannot be read is left out (a capture cannot thin it
 * either); the files and the log are never written.
 */
export function keptCounts(dir: string = configDir(), current: Preferences["kept"], next: Preferences["kept"], now: Date = new Date()): KeptCounts {
  const store = fileSnapshotStore(dir);
  const histories: ListHistory[] = [];
  for (const key of store.keys()) {
    try {
      const history = store.load(key);
      if (history !== undefined) {
        histories.push(history);
      }
    } catch {
      // Not counted.
    }
  }
  const records = fileRunLog(dir).read();
  const logEntries = countRunRecordsOlderThan(records, now, next.runLogDays);
  const oldest = Math.min(...records.map((r) => Date.parse(r.at)));
  const heldDays = records.length === 0 ? 0 : Math.min((now.getTime() - oldest) / DAY_MS, current.runLogDays);
  return {
    versions: countThinned(histories, now, keepOf(next)),
    logEntries,
    logDays: logEntries === 0 ? 0 : Math.max(0, Math.ceil(heldDays - next.runLogDays)),
  };
}
