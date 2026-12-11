/** Whether a change of how long things are kept would make any of them shorter, which deletes what is older. */

import type { Preferences } from "./preferences.js";

export function shortened(current: Preferences["kept"], next: Preferences["kept"]): boolean {
  return (Object.keys(current) as (keyof Preferences["kept"])[]).some((field) => next[field] < current[field]);
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What a confirmation asks about: the counts `keptCounts` found. */
export function shorteningMessage(counts: { versions: number; logEntries: number }): string {
  return `This removes ${plural(counts.versions, "snapshot version", "snapshot versions")} (as each list next changes) and ${plural(counts.logEntries, "job log entry", "job log entries")}. They cannot be brought back.`;
}

export type ShorteningCheck =
  | { kind: "ok" }
  | { kind: "ask"; message: string; versions: number; logEntries: number }
  | { kind: "failed"; message: string };

/**
 * Whether a change may be written: at once when it shortens nothing, is confirmed, or would remove
 * nothing; otherwise it asks with what it would remove (`counts` is only called then, and may throw).
 */
export function confirmShortening(
  current: Preferences["kept"],
  next: Preferences["kept"],
  confirmed: boolean,
  counts: () => { versions: number; logEntries: number },
): ShorteningCheck {
  if (confirmed || !shortened(current, next)) {
    return { kind: "ok" };
  }
  let found: { versions: number; logEntries: number };
  try {
    found = counts();
  } catch (error) {
    return { kind: "failed", message: `Could not count what would be removed: ${(error as Error).message}` };
  }
  if (found.versions === 0 && found.logEntries === 0) {
    return { kind: "ok" };
  }
  return { kind: "ask", message: shorteningMessage(found), versions: found.versions, logEntries: found.logEntries };
}
