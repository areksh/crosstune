/** Which files a backup makes and keeps, and when it is due. Pure. */

import { nextRunAt, retryAt } from "../jobs/schedule.js";
import type { ServiceName } from "../services/names.js";
import { labelOf } from "../services/errors.js";
import type { BackupConfig, BackupOutcome, BackupState } from "./model.js";

/** `crosstune-<service>-YYYY-MM-DD.json`, by the UTC date. */
export function backupFileName(service: ServiceName, at: Date): string {
  return `crosstune-${service}-${at.toISOString().slice(0, 10)}.json`;
}

/** The files of `names` that this feature wrote for `service`, newest first (by the date in the name). */
export function ownFiles(names: readonly string[], service: ServiceName): string[] {
  const pattern = new RegExp(`^crosstune-${service}-\\d{4}-\\d{2}-\\d{2}\\.json$`);
  return names.filter((name) => pattern.test(name)).sort().reverse();
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function withoutTime(text: string): string | undefined {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== "object" || data === null || Array.isArray(data) || !("favourites" in data)) {
      return undefined;
    }
    const { exportedAt: _time, ...rest } = data as Record<string, unknown>;
    return canonical(rest);
  } catch {
    return undefined;
  }
}

/** Equal apart from `exportedAt`; false when either is not a backup. */
export function sameBackup(a: string, b: string): boolean {
  const left = withoutTime(a);
  return left !== undefined && left === withoutTime(b);
}

/** The own files of `service` beyond the newest `keep`. */
export function filesToRemove(names: readonly string[], service: ServiceName, keep: number): string[] {
  return ownFiles(names, service).slice(keep);
}

export function isDue(state: BackupState | undefined, now: Date): boolean {
  if (state?.nextRunAt === undefined) {
    return true;
  }
  return new Date(state.nextRunAt).getTime() <= now.getTime();
}

export function afterRun(
  state: BackupState | undefined,
  config: BackupConfig,
  outcome: BackupOutcome,
  now: Date,
): BackupState {
  if (outcome.status === "failed") {
    const failures = (state?.failures ?? 0) + 1;
    return {
      lastRunAt: now.toISOString(),
      nextRunAt: retryAt(config.schedule, now, failures).toISOString(),
      failures,
      last: outcome,
    };
  }
  return {
    lastRunAt: now.toISOString(),
    nextRunAt: nextRunAt(config.schedule, now).toISOString(),
    failures: 0,
    last: outcome,
  };
}

/** One line per service, for the CLI and the page. */
export function describeOutcome(outcome: BackupOutcome): string[] {
  if (outcome.services.length === 0) {
    return outcome.error === undefined ? [] : [outcome.error];
  }
  return outcome.services.map((entry) => {
    const label = labelOf(entry.service);
    switch (entry.result) {
      case "written":
        return `${label}: backed up to ${entry.file ?? ""}${entry.removed > 0 ? `, ${entry.removed} older removed` : ""}`;
      case "unchanged":
        return `${label}: nothing changed since the last backup`;
      case "failed":
        return `${label}: failed (${entry.error ?? "unknown error"})`;
    }
  });
}
