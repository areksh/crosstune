/** What a scheduled pass does about the backup. Never throws. */

import type { BackupConfig, BackupOutcome, UpkeepState } from "./model.js";
import { afterRun, describeOutcome, isDue } from "./plan.js";

export interface UpkeepDeps {
  /** May throw (an unreadable settings.json). */
  config(): { config?: BackupConfig; problems: string[] };
  state: { load(): UpkeepState; save(state: UpkeepState): void };
  run(config: BackupConfig): Promise<BackupOutcome>;
  now(): Date;
  log(line: string): void;
  warn(line: string): void;
}

/** What the caller keeps for the life of the process. */
export interface UpkeepMemo {
  /** Epoch milliseconds before which no backup is attempted: its state could not be saved. */
  notBefore?: number;
}

/** How long a backup whose state could not be saved is left alone. */
export const SAVE_RETRY_MS = 15 * 60 * 1000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** @param jobsStatus what the job runner said: a `busy` pass leaves the backup to the one that holds the lock. */
export async function runUpkeep(deps: UpkeepDeps, jobsStatus?: string, memo?: UpkeepMemo): Promise<void> {
  if (jobsStatus === "busy") {
    return;
  }
  try {
    if (memo?.notBefore !== undefined && deps.now().getTime() < memo.notBefore) {
      return;
    }
    const { config } = deps.config();
    if (config === undefined) {
      return;
    }
    const now = deps.now();
    const before = deps.state.load();
    if (!isDue(before.backup, now)) {
      return;
    }
    const outcome = await deps.run(config);
    try {
      deps.state.save({ ...before, backup: afterRun(before.backup, config, outcome, now) });
      if (memo !== undefined) {
        delete memo.notBefore;
      }
    } catch (error) {
      if (memo === undefined) {
        throw error;
      }
      memo.notBefore = now.getTime() + SAVE_RETRY_MS;
      deps.warn(`Backup: its state could not be saved (${messageOf(error)}); not trying again for 15 minutes.`);
    }
    for (const line of describeOutcome(outcome)) {
      deps.log(`Backup: ${line}`);
    }
  } catch (error) {
    try {
      deps.warn(`Backup skipped: ${messageOf(error)}`);
    } catch {
      // Nothing may escape.
    }
  }
}
