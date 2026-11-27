/** The wording and parsing behind Settings' Scheduled backup section. */

import { describeOutcome } from "../backup/plan.js";
import type { BackupConfig, BackupState } from "../backup/model.js";

/** `MAX_KEEP` of the model, which the page cannot import (it reaches node:crypto); the server checks it again. */
const MAX_KEEP = 365;

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** `every day at 04:00`, `every Monday at 03:30`. */
export function scheduleWords(schedule: BackupConfig["schedule"]): string {
  return schedule.every === "week"
    ? `every ${WEEKDAYS[schedule.weekday] ?? "week"} at ${schedule.at}`
    : `every day at ${schedule.at}`;
}

/** The last run, what it did, and the next run; `format` writes a date and time. */
export function stateLines(
  state: BackupState | null,
  now: Date,
  format: (date: Date) => string = (date) => date.toLocaleString(),
): string[] {
  if (state?.lastRunAt === undefined) {
    return ["Not run yet."];
  }
  const lines = [`Last run ${format(new Date(state.lastRunAt))}`];
  if (state.last !== undefined) {
    lines.push(...describeOutcome(state.last));
  }
  if (state.nextRunAt !== undefined) {
    const next = new Date(state.nextRunAt);
    lines.push(next.getTime() <= now.getTime() ? "Next run at the next scheduled pass" : `Next run ${format(next)}`);
  }
  return lines;
}

/**
 * The body to PUT from the form's fields.
 *
 * @throws {Error} with the message to show, for a number that is not a whole number from 1 to 365.
 */
export function configFrom(fields: { directory: string; keep: string; every: string; weekday: string; at: string }): unknown {
  const keepText = fields.keep.trim();
  const keep = Number(keepText);
  if (keepText !== "" && (!/^\d+$/.test(keepText) || keep < 1 || keep > MAX_KEEP)) {
    throw new Error(`How many to keep must be a whole number from 1 to ${MAX_KEEP}.`);
  }
  const schedule =
    fields.every === "week"
      ? { every: "week", weekday: Number(fields.weekday), at: fields.at }
      : { every: "day", at: fields.at };
  return { directory: fields.directory.trim(), ...(keepText !== "" && { keep }), schedule };
}
