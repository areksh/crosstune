/**
 * What the "This week" panel on the Jobs page says, as text. DOM-free and
 * tested; src/web/views/this-week.ts draws it. Only types from the digest: the
 * page bundle must not pull in the server's modules, so the row's text is
 * restated here and a test holds it equal to `rowLine` in src/jobs/digest.ts
 * (the command line and the weekly message print that one).
 */

import type { Digest, DigestRow } from "../jobs/digest.js";

export type RowState = "failed" | "conflict" | "waiting" | "changed";

/** Rows listed before the list folds into a `<details>`. */
export const FOLD_AFTER = 5;

/** The word shown beside a row (nothing for a plain change), so no state rests on colour alone. */
export const STATE_WORDS: Readonly<Record<RowState, string>> = {
  failed: "failed",
  conflict: "in conflict",
  waiting: "suggestions waiting",
  changed: "",
};

function plural(n: number, word: string): string {
  return `${n} ${n === 1 ? word : word.endsWith("s") ? `${word}es` : `${word}s`}`;
}

/** `+12 -3 songs`, `+1 song`, `-1 song`; nothing when there are none. */
function songs(added: number, removed: number): string | undefined {
  if (added > 0 && removed > 0) {
    return `+${added} -${removed} songs`;
  }
  if (added > 0) {
    return `+${plural(added, "song")}`;
  }
  return removed > 0 ? `-${plural(removed, "song")}` : undefined;
}

/** `This week: 12 playlists ran 340 times; +48 -17 songs, 3 replaced.` */
export function headline(digest: Digest, locale?: string): string {
  const { totals } = digest;
  if (totals.passes === 0) {
    return "No scheduled pass ran this week.";
  }
  const changes = [songs(totals.added, totals.removed), totals.replaced > 0 ? `${totals.replaced} replaced` : undefined].filter(
    (part) => part !== undefined,
  );
  const ran = `${plural(totals.playlists, "playlist")} ran ${totals.passes} ${totals.passes === 1 ? "time" : "times"}`;
  const start = digest.since === undefined ? "This week" : `Since ${new Date(digest.since).toLocaleDateString(locale)}`;
  const failed = totals.failed > 0 ? ` ${totals.failed} failed.` : "";
  return `${start}: ${ran}; ${changes.length > 0 ? changes.join(", ") : "nothing changed"}.${failed}`;
}

/** The row's text without its name: `28 passes, +12 -3 songs, 2 replaced; 1 failed; 4 suggestions waiting`. */
export function rowText(row: DigestRow): string {
  const main = [
    plural(row.passes, "pass"),
    songs(row.added, row.removed + row.tidyRemoved),
    row.replaced > 0 ? `${row.replaced} replaced` : undefined,
    row.dismissed > 0 ? `${row.dismissed} kept out` : undefined,
  ];
  const groups = [
    main.filter((part) => part !== undefined).join(", "),
    row.failed > 0 ? `${row.failed} failed` : undefined,
    row.paused > 0 ? `${row.paused} paused` : undefined,
    row.conflicts > 0 ? "in conflict" : undefined,
    row.waiting > 0 ? `${plural(row.waiting, "suggestion")} waiting` : undefined,
  ];
  return groups.filter((part) => part !== undefined).join("; ");
}

export function rowState(row: DigestRow): RowState {
  if (row.last.status === "failed" || row.last.status === "paused") {
    return "failed";
  }
  if (row.kind === "linked" && row.last.status === "conflict") {
    return "conflict";
  }
  return row.waiting > 0 ? "waiting" : "changed";
}

/** `3 more ran with nothing to report.` (`more` when rows are listed above it). */
export function quietLine(quiet: number, more: boolean): string {
  return `${quiet} ${more ? "more " : ""}ran with nothing to report.`;
}

/** The fold's summary: `Show 8 playlists`. */
export function foldLabel(n: number): string {
  return `Show ${plural(n, "playlist")}`;
}
