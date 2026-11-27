/** Applying what `backup set` was given to the stored settings. Pure. */

import { backupConfig, BackupError, DEFAULT_BACKUP_SCHEDULE, DEFAULT_KEEP, type BackupConfig } from "./model.js";

/** What `backup set` was given. */
export interface BackupChange {
  directory?: string;
  keep?: number;
  every?: "day" | "week";
  at?: string;
  weekday?: number;
}

/**
 * The stored settings (or the defaults the first time) with `change` laid over
 * them, checked as a whole.
 *
 * @throws {BackupError} when the result is not acceptable, or there is no folder yet.
 */
export function changedBackup(
  current: BackupConfig | undefined,
  change: BackupChange,
  isAbsolute: (path: string) => boolean,
): BackupConfig {
  const directory = change.directory ?? current?.directory;
  if (directory === undefined) {
    throw new BackupError("Give the folder for the backups: crosstune backup set --dir <folder>");
  }
  const base = current?.schedule ?? DEFAULT_BACKUP_SCHEDULE;
  const every = change.every ?? base.every;
  const at = change.at ?? base.at;
  if (every === "day" && change.weekday !== undefined) {
    throw new BackupError("--weekday applies only to a weekly schedule");
  }
  const weekday = change.weekday ?? (base.every === "week" ? base.weekday : 1);
  const schedule = every === "week" ? { every, at, weekday } : { every, at };
  return backupConfig({ directory, keep: change.keep ?? current?.keep ?? DEFAULT_KEEP, schedule }, isAbsolute);
}
