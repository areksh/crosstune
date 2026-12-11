/**
 * When the weekly summary is due and what it says. Pure: the clock and the
 * state come in, the answer and the message go out (the send is in `pass.ts`).
 * The summary itself is `src/jobs/digest.ts`.
 */

import { localDay, noPassLine, quietLine, rowLine, totalsLine, type Digest } from "../jobs/digest.js";
import type { Message } from "./message.js";

/** Monday, as `Date#getDay` counts it. */
export const DIGEST_WEEKDAY = 1;
export const DIGEST_HOUR = 8;

/** Rows of a summary before "and k more", and lines that need attention likewise. */
export const MAX_DIGEST_ROWS = 15;
export const MAX_DIGEST_ATTENTION = 5;

/** When the weekly summary goes: a weekday (0 is Sunday) and an hour, local time. */
export interface DigestWhen {
  weekday: number;
  hour: number;
}

const DIGEST_WHEN: DigestWhen = { weekday: DIGEST_WEEKDAY, hour: DIGEST_HOUR };

/** The latest Monday 08:00 local time (or the weekday and hour given) at or before `now` (it follows daylight saving). */
export function digestSlot(now: Date, when: DigestWhen = DIGEST_WHEN): Date {
  const back = (now.getDay() - when.weekday + 7) % 7;
  const slot = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, when.hour, 0, 0, 0);
  return slot.getTime() > now.getTime() ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - back - 7, when.hour, 0, 0, 0) : slot;
}

/**
 * "send" when the slot is later than what was last sent or noted; "note" when
 * nothing usable is recorded yet (record now, send nothing); else "wait" (a
 * record in the future, from a clock set back, waits too).
 */
export function digestDue(now: Date, state: { digestAt?: string }, when: DigestWhen = DIGEST_WHEN): "send" | "note" | "wait" {
  const at = state.digestAt === undefined ? NaN : Date.parse(state.digestAt);
  if (Number.isNaN(at)) {
    return "note";
  }
  return digestSlot(now, when).getTime() > at ? "send" : "wait";
}

/**
 * The weekly message; undefined only when no pass ran in the period and
 * nothing needs attention. What needs attention comes first (a channel cuts a
 * long body from the end), then the rows, the quiet line and the totals; with
 * no pass, a line saying so comes before it instead. Names and counts only.
 */
export function digestMessage(digest: Digest, attention: readonly string[]): Message | undefined {
  const ran = digest.totals.passes > 0;
  if (!ran && attention.length === 0) {
    return undefined;
  }
  const needs: string[] = [];
  if (attention.length > 0) {
    needs.push("Needs attention:", ...attention.slice(0, MAX_DIGEST_ATTENTION).map((line) => `- ${line}`));
    if (attention.length > MAX_DIGEST_ATTENTION) {
      needs.push(`and ${attention.length - MAX_DIGEST_ATTENTION} more`);
    }
  }
  const title = `crosstune: ${digest.since !== undefined ? `since ${localDay(digest.since)}` : digest.days === 1 ? "the last day" : `the last ${digest.days} days`}`;
  if (!ran) {
    return { title, body: [noPassLine(digest), ...needs].join("\n"), urgent: false };
  }
  const lines = [...needs, ...digest.rows.slice(0, MAX_DIGEST_ROWS).map((row) => `${row.name}: ${rowLine(row)}`)];
  if (digest.rows.length > MAX_DIGEST_ROWS) {
    lines.push(`and ${digest.rows.length - MAX_DIGEST_ROWS} more`);
  }
  if (digest.quiet > 0) {
    lines.push(quietLine(digest));
  }
  lines.push(totalsLine(digest));
  return { title, body: lines.join("\n"), urgent: false };
}
