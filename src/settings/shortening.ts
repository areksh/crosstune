/** Whether a change of how long things are kept would make any of them shorter, which deletes what is older. */

import type { Preferences } from "./preferences.js";

export function shortened(current: Preferences["kept"], next: Preferences["kept"]): boolean {
  return (Object.keys(current) as (keyof Preferences["kept"])[]).some((field) => next[field] < current[field]);
}

/** What a confirmation asks about: the counts `keptCounts` found. */
export function shorteningMessage(counts: { versions: number; logEntries: number }): string {
  return `This removes ${counts.versions} snapshot versions (as each list next changes) and ${counts.logEntries} job log entries. They cannot be brought back.`;
}
