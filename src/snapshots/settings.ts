/**
 * When the scheduled capture of every list runs: the `snapshots` section of
 * `settings.json`, `{ schedule: { every: "day", at: "04:30" } }` when on and
 * absent when off (as the backup's is). Pure.
 */

import { schedule as parseSchedule } from "../jobs/model.js";

export interface SnapshotsConfig {
  schedule: { every: "day"; at: string };
}

/** After the backup's 04:00, so the two do not read the services together. */
export const DEFAULT_SNAPSHOT_SCHEDULE = { every: "day", at: "04:30" } as const;

/** A setting that is not acceptable. */
export class SnapshotsError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Strict, for a command or a request. */
export function snapshotsConfig(raw: unknown): SnapshotsConfig {
  if (!isRecord(raw)) {
    throw new SnapshotsError("the snapshots settings must be an object");
  }
  for (const key of Object.keys(raw)) {
    if (key !== "schedule") {
      throw new SnapshotsError(`unknown setting: ${key}`);
    }
  }
  const given = raw["schedule"];
  if (given === undefined) {
    return { schedule: { ...DEFAULT_SNAPSHOT_SCHEDULE } };
  }
  if (!isRecord(given) || given["every"] !== "day") {
    throw new SnapshotsError("the schedule must be every day");
  }
  try {
    const parsed = parseSchedule(given);
    return { schedule: { every: "day", at: parsed.every === "day" ? parsed.at : DEFAULT_SNAPSHOT_SCHEDULE.at } };
  } catch {
    throw new SnapshotsError("schedule.at must be a time such as 04:30");
  }
}

/** Lenient, for the file: no config when absent or unusable, and why. */
export function readSnapshotsConfig(raw: unknown): { config?: SnapshotsConfig; problems: string[] } {
  if (raw === undefined) {
    return { problems: [] };
  }
  try {
    return { config: snapshotsConfig(raw), problems: [] };
  } catch (error) {
    return { problems: [error instanceof SnapshotsError ? error.message : "the snapshots settings are unusable"] };
  }
}
