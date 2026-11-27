/** Which files a backup makes and keeps, and when it is due. Pure. */

import { nextRunAt, retryAt } from "../jobs/schedule.js";
import { SERVICES, type ServiceName } from "../services/names.js";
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

/** A backup's top level, or undefined when the text is not one. */
function backupObject(text: string): Record<string, unknown> | undefined {
  try {
    const data: unknown = JSON.parse(text);
    return typeof data === "object" && data !== null && !Array.isArray(data) && "favourites" in data
      ? (data as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function withoutTime(text: string): string | undefined {
  const data = backupObject(text);
  if (data === undefined) {
    return undefined;
  }
  const { exportedAt: _time, ...rest } = data;
  return canonical(rest);
}

/** Equal apart from `exportedAt`; false when either is not a backup. */
export function sameBackup(a: string, b: string): boolean {
  const left = withoutTime(a);
  return left !== undefined && left === withoutTime(b);
}

/** The service-tagged user id a serialised backup names; undefined when it names none or is not a backup. */
export function backupAccount(text: string): string | undefined {
  const account = backupObject(text)?.["account"];
  return typeof account === "object" && account !== null && typeof (account as Record<string, unknown>)["id"] === "string"
    ? ((account as Record<string, unknown>)["id"] as string)
    : undefined;
}

/**
 * The own files of `service` beyond the newest `keep`, ranking `written` (the
 * file just written) first, then those dated before it, then those dated after
 * it (a clock that ran ahead, a file put there by hand), each newest first.
 * `written` itself is never returned.
 */
export function filesToRemove(names: readonly string[], service: ServiceName, keep: number, written: string): string[] {
  const others = ownFiles(names, service).filter((name) => name !== written);
  const ranked = [written, ...others.filter((name) => name < written), ...others.filter((name) => name > written)];
  return ranked.slice(Math.max(keep, 1));
}

export function isDue(state: BackupState | undefined, now: Date): boolean {
  if (state?.nextRunAt === undefined) {
    return true;
  }
  return new Date(state.nextRunAt).getTime() <= now.getTime();
}

/** Each service of `outcome` with its failures in a row: none after a good run, one more after a failed one. */
function serviceFailuresAfter(
  before: BackupState["serviceFailures"],
  outcome: BackupOutcome,
): NonNullable<BackupState["serviceFailures"]> {
  const counts: NonNullable<BackupState["serviceFailures"]> = {};
  for (const entry of outcome.services) {
    counts[entry.service] = entry.result === "failed" ? (before?.[entry.service] ?? 0) + 1 : 0;
  }
  return counts;
}

export function afterRun(
  state: BackupState | undefined,
  config: BackupConfig,
  outcome: BackupOutcome,
  now: Date,
): BackupState {
  const serviceFailures = serviceFailuresAfter(state?.serviceFailures, outcome);
  if (outcome.status === "failed") {
    const failures = (state?.failures ?? 0) + 1;
    return {
      lastRunAt: now.toISOString(),
      nextRunAt: retryAt(config.schedule, now, failures).toISOString(),
      failures,
      serviceFailures,
      last: outcome,
    };
  }
  return {
    lastRunAt: now.toISOString(),
    nextRunAt: nextRunAt(config.schedule, now).toISOString(),
    failures: 0,
    serviceFailures,
    last: outcome,
  };
}

/** How many failures in a row the backup, or one service of it, needs before it is told: one may be a passing blip. */
export const TELL_AFTER_FAILURES = 2;

/** The services that have failed {@link TELL_AFTER_FAILURES} times running or more, in the services' order. */
export function failedServices(state: BackupState | undefined): ServiceName[] {
  return SERVICES.filter((service) => (state?.serviceFailures?.[service] ?? 0) >= TELL_AFTER_FAILURES);
}

export function sameSchedule(a: BackupConfig["schedule"], b: BackupConfig["schedule"]): boolean {
  return a.every === b.every && a.at === b.at && (a.every !== "week" || (b.every === "week" && a.weekday === b.weekday));
}

/**
 * The state once the schedule has changed: the next run follows the new
 * schedule, or, after failures, the retry if it comes first. A state with no
 * next run (none yet) is left as it is.
 */
export function afterScheduleChange(
  state: BackupState | undefined,
  schedule: BackupConfig["schedule"],
  now: Date,
): BackupState | undefined {
  if (state?.nextRunAt === undefined) {
    return state;
  }
  const slot = nextRunAt(schedule, now);
  const retry = new Date(state.nextRunAt);
  const next = state.failures > 0 && retry.getTime() < slot.getTime() ? retry : slot;
  return { ...state, nextRunAt: next.toISOString() };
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
