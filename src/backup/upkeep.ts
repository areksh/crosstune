/** What a scheduled pass does about the backup, and a backup made at once. */

import { onceWarned } from "../settings/once-warned.js";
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
  /** Epoch milliseconds before which no scheduled backup is attempted: its state could not be saved, or the run threw. */
  notBefore?: number;
  /** A backup is running in this process: the scheduled one or one asked for now. */
  running?: boolean;
}

/** How long a backup whose state could not be saved, or whose run threw, is left alone. */
export const SAVE_RETRY_MS = 15 * 60 * 1000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `config` that, once it has thrown, reads as no backup set up until it reads again: warned of once a breakage. */
export function onceWarnedConfig(config: UpkeepDeps["config"]): UpkeepDeps["config"] {
  return onceWarned(config, () => ({ problems: [] }));
}

/**
 * Keep what a run did. The settings and the state are read again just before
 * saving, so a backup turned off while it ran stays off and what was saved
 * meanwhile is kept.
 *
 * @param at when the run began.
 * @returns whether it was kept (not when no backup is set up any more).
 * @throws whatever reading the settings or saving the state throws.
 */
export function keepOutcome(deps: Pick<UpkeepDeps, "config" | "state">, outcome: BackupOutcome, at: Date): boolean {
  const { config } = deps.config();
  if (config === undefined) {
    return false;
  }
  const state = deps.state.load();
  deps.state.save({ ...state, backup: afterRun(state.backup, config, outcome, at) });
  return true;
}

/**
 * Back up now, whatever the schedule, and keep the state it leaves.
 *
 * @returns undefined, having run nothing, while a backup is running in this process.
 * @throws what the run, or keeping its state, throws.
 */
export async function backUpNow(
  deps: Pick<UpkeepDeps, "config" | "state" | "run" | "now">,
  config: BackupConfig,
  memo: UpkeepMemo,
): Promise<BackupOutcome | undefined> {
  if (memo.running === true) {
    return undefined;
  }
  memo.running = true;
  try {
    const at = deps.now();
    const outcome = await deps.run(config);
    keepOutcome(deps, outcome, at);
    return outcome;
  } finally {
    memo.running = false;
  }
}

/**
 * The scheduled pass's backup, when it is due. Never throws.
 *
 * @param jobsStatus what the job runner said: a `busy` pass leaves the backup to the one that holds the lock.
 * @param memo kept by the caller for the life of the process; without one, each call starts afresh.
 */
export async function runUpkeep(deps: UpkeepDeps, jobsStatus?: string, memo: UpkeepMemo = {}): Promise<void> {
  if (jobsStatus === "busy") {
    return;
  }
  let ran = false;
  let mine = false;
  try {
    if (memo.running === true) {
      return;
    }
    if (memo.notBefore !== undefined && deps.now().getTime() < memo.notBefore) {
      return;
    }
    const { config } = deps.config();
    if (config === undefined) {
      return;
    }
    const now = deps.now();
    if (!isDue(deps.state.load().backup, now)) {
      return;
    }
    memo.running = mine = true;
    let outcome: BackupOutcome;
    try {
      outcome = await deps.run(config);
    } catch (error) {
      memo.notBefore = deps.now().getTime() + SAVE_RETRY_MS;
      throw error;
    }
    ran = true;
    try {
      keepOutcome(deps, outcome, now);
      delete memo.notBefore;
    } catch (error) {
      memo.notBefore = deps.now().getTime() + SAVE_RETRY_MS;
      deps.warn(`Backup: its state could not be saved (${messageOf(error)}); not trying again for 15 minutes.`);
    }
    for (const line of describeOutcome(outcome)) {
      try {
        deps.log(`Backup: ${line}`);
      } catch {
        // A line that cannot be logged stops no other.
      }
    }
  } catch (error) {
    try {
      deps.warn(ran ? `Backup ran, but ${messageOf(error)}` : `Backup skipped: ${messageOf(error)}`);
    } catch {
      // Nothing may escape.
    }
  } finally {
    if (mine) {
      memo.running = false;
    }
  }
}
