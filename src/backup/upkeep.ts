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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** @param jobsStatus what the job runner said: a `busy` pass leaves the backup to the one that holds the lock. */
export async function runUpkeep(deps: UpkeepDeps, jobsStatus?: string): Promise<void> {
  if (jobsStatus === "busy") {
    return;
  }
  try {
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
    for (const line of describeOutcome(outcome)) {
      deps.log(`Backup: ${line}`);
    }
    deps.state.save({ ...before, backup: afterRun(before.backup, config, outcome, now) });
  } catch (error) {
    try {
      deps.warn(`Backup skipped: ${messageOf(error)}`);
    } catch {
      // Nothing may escape.
    }
  }
}
