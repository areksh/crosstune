/**
 * When the weekly summary is due and what it says. Pure: the clock and the
 * state come in, the answer and the message go out (the send is in `pass.ts`).
 * The summary itself is `src/jobs/digest.ts`.
 */

import { quietLine, rowLine, totalsLine, type Digest } from "../jobs/digest.js";
import type { Message } from "./message.js";

/** Monday, as `Date#getDay` counts it. */
export const DIGEST_WEEKDAY = 1;
export const DIGEST_HOUR = 8;

/** Rows of a summary before "and k more", and lines that need attention likewise. */
export const MAX_DIGEST_ROWS = 15;
export const MAX_DIGEST_ATTENTION = 5;

/** The latest Monday 08:00 local time at or before `now` (it follows daylight saving). */
export function digestSlot(now: Date): Date {
  const back = (now.getDay() - DIGEST_WEEKDAY + 7) % 7;
  const slot = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, DIGEST_HOUR, 0, 0, 0);
  return slot.getTime() > now.getTime() ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - back - 7, DIGEST_HOUR, 0, 0, 0) : slot;
}

/**
 * "send" when the slot is later than what was last sent or noted; "note" when
 * nothing usable is recorded yet (record now, send nothing); else "wait" (a
 * record in the future, from a clock set back, waits too).
 */
export function digestDue(now: Date, state: { digestAt?: string }): "send" | "note" | "wait" {
  const at = state.digestAt === undefined ? NaN : Date.parse(state.digestAt);
  if (Number.isNaN(at)) {
    return "note";
  }
  return digestSlot(now).getTime() > at ? "send" : "wait";
}

/** The weekly message; undefined when no pass ran in the period. Names and counts only. */
export function digestMessage(digest: Digest, attention: readonly string[]): Message | undefined {
  if (digest.totals.passes === 0) {
    return undefined;
  }
  const lines = digest.rows.slice(0, MAX_DIGEST_ROWS).map((row) => `${row.name}: ${rowLine(row)}`);
  if (digest.rows.length > MAX_DIGEST_ROWS) {
    lines.push(`and ${digest.rows.length - MAX_DIGEST_ROWS} more`);
  }
  if (digest.quiet > 0) {
    lines.push(quietLine(digest));
  }
  lines.push(totalsLine(digest));
  if (attention.length > 0) {
    lines.push("Needs attention:", ...attention.slice(0, MAX_DIGEST_ATTENTION).map((line) => `- ${line}`));
    if (attention.length > MAX_DIGEST_ATTENTION) {
      lines.push(`and ${attention.length - MAX_DIGEST_ATTENTION} more`);
    }
  }
  return { title: `crosstune: ${digest.days === 1 ? "the last day" : `the last ${digest.days} days`}`, body: lines.join("\n"), urgent: false };
}
