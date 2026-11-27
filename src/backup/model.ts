/**
 * A scheduled backup's settings, and what is kept of its runs. Pure; the file
 * they live in is written by a later layer.
 *
 * The folder can hold a user name, so no message in this file repeats it.
 */

import type { Schedule } from "../jobs/model.js";
import { schedule as parseSchedule } from "../jobs/model.js";
import type { ServiceName } from "../services/names.js";
import { DEFAULT_KEEP, MAX_KEEP } from "./limits.js";

export interface BackupConfig {
  directory: string;
  keep: number;
  schedule: Exclude<Schedule, { every: "hour" }>;
}

export { DEFAULT_KEEP, MAX_KEEP } from "./limits.js";
export const DEFAULT_BACKUP_SCHEDULE = { every: "day", at: "04:00" } as const;
const MAX_DIRECTORY_LENGTH = 1000;
const KEYS = ["directory", "keep", "schedule"];

/** A setting that is not acceptable. */
export class BackupError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scheduleOf(raw: unknown): BackupConfig["schedule"] {
  if (raw === undefined) {
    return { ...DEFAULT_BACKUP_SCHEDULE };
  }
  if (!isRecord(raw) || (raw["every"] !== "day" && raw["every"] !== "week")) {
    throw new BackupError("the schedule must be every day or every week");
  }
  try {
    return parseSchedule(raw) as BackupConfig["schedule"];
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("schedule.at ")) {
      throw new BackupError("schedule.at must be a time such as 04:00");
    }
    throw new BackupError(message.replace(/^schedule\./, "schedule "));
  }
}

/** Strict, for a command or a request. */
export function backupConfig(raw: unknown, isAbsolute: (path: string) => boolean): BackupConfig {
  if (!isRecord(raw)) {
    throw new BackupError("the backup settings must be an object");
  }
  for (const key of Object.keys(raw)) {
    if (!KEYS.includes(key)) {
      throw new BackupError(`unknown setting: ${key}`);
    }
  }
  const directory = raw["directory"];
  if (typeof directory !== "string" || directory.trim() === "") {
    throw new BackupError("a folder is needed");
  }
  if (directory.length > MAX_DIRECTORY_LENGTH) {
    throw new BackupError(`the folder name is too long (at most ${MAX_DIRECTORY_LENGTH} characters)`);
  }
  if (!isAbsolute(directory)) {
    throw new BackupError("the folder must be an absolute path");
  }
  const keep = raw["keep"] === undefined ? DEFAULT_KEEP : raw["keep"];
  if (typeof keep !== "number" || !Number.isInteger(keep) || keep < 1 || keep > MAX_KEEP) {
    throw new BackupError(`keep must be a whole number from 1 to ${MAX_KEEP}`);
  }
  return { directory, keep, schedule: scheduleOf(raw["schedule"]) };
}

/** Lenient, for the file: no config when absent or unusable, and why. */
export function readBackupConfig(
  raw: unknown,
  isAbsolute: (path: string) => boolean,
): { config?: BackupConfig; problems: string[] } {
  if (raw === undefined) {
    return { problems: [] };
  }
  try {
    return { config: backupConfig(raw, isAbsolute), problems: [] };
  } catch (error) {
    return { problems: [error instanceof BackupError ? error.message : "the backup settings are unusable"] };
  }
}

export interface ServiceOutcome {
  service: ServiceName;
  result: "written" | "unchanged" | "failed";
  file?: string;
  removed: number;
  error?: string;
}

export interface BackupOutcome {
  at: string;
  status: "ok" | "partial" | "failed";
  services: ServiceOutcome[];
  error?: string;
}

export interface BackupState {
  lastRunAt?: string;
  nextRunAt?: string;
  failures: number;
  /** Each service's failed runs in a row, for the services the last run named. */
  serviceFailures?: Partial<Record<ServiceName, number>>;
  last?: BackupOutcome;
}

export interface UpkeepState {
  backup?: BackupState;
  /** When a scheduled pass last ran (not a `busy` one), at most every 5 minutes: what `crosstune doctor` looks for. */
  lastPassAt?: string;
}
