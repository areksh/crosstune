/**
 * A summary of what the scheduled passes did over a period, read from the run
 * log (managed playlists' passes and linked playlists' syncs alike). Pure: the
 * records come in, the digest and its text go out; nothing is written.
 */

import type { Notice } from "../notify/notices.js";
import type { RunResultSummary } from "./model.js";
import type { RunRecord } from "./stores.js";

export const DIGEST_DAYS = 7;
export const MAX_DIGEST_DAYS = 90;

const DAY_MS = 86_400_000;

export interface DigestRow {
  id: string;
  name: string;
  kind: "managed" | "linked";
  passes: number;
  ok: number;
  failed: number;
  paused: number;
  conflicts: number;
  added: number;
  removed: number;
  replaced: number;
  tidyRemoved: number;
  dismissed: number;
  /** Suggestions left by the latest pass. */
  waiting: number;
  last: { at: string; status: RunResultSummary["status"] };
}

export interface Digest {
  from: string;
  to: string;
  days: number;
  /** When the log does not reach back to `from`: the oldest record's time. */
  since?: string;
  /** Only playlists with a change, a failure, a conflict, a pause or something waiting. */
  rows: DigestRow[];
  /** Playlists that ran with nothing to report. */
  quiet: number;
  /** `removed` counts songs a tidy-up removed too, as the text does. */
  totals: { playlists: number; passes: number; added: number; removed: number; replaced: number; failed: number; conflicts: number };
}

const STATUSES: readonly string[] = ["ok", "partial", "failed", "paused", "conflict"];

interface Reading {
  record: RunRecord;
  time: number;
}

/** The record's time, or undefined when it cannot be read. */
function readable(record: RunRecord): Reading | undefined {
  if (typeof record.jobId !== "string" || record.jobId === "") {
    return undefined;
  }
  const result = (record as { result?: unknown }).result;
  if (typeof result !== "object" || result === null || !STATUSES.includes((result as { status?: unknown }).status as string)) {
    return undefined;
  }
  const time = Date.parse(record.at);
  return Number.isFinite(time) ? { record, time } : undefined;
}

function whole(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function changed(row: DigestRow): number {
  return row.added + row.removed + row.replaced + row.tidyRemoved;
}

/** Whether the playlist has anything to list. */
function worthListing(row: DigestRow): boolean {
  return changed(row) > 0 || row.failed > 0 || row.paused > 0 || row.conflicts > 0 || row.waiting > 0;
}

/** Failed or paused at its latest pass first, then in conflict at it, then the rest. */
function rank(row: DigestRow): number {
  return row.last.status === "failed" || row.last.status === "paused" ? 0 : row.last.status === "conflict" ? 1 : 2;
}

/**
 * The digest of the last `days` days (1 to 90, 7 by default) before `now`.
 * Give it every record the log holds: it picks the period itself, and says
 * from when the log goes when that is later than the period's start. A record
 * with a status this code does not know (or no readable time or job id) is
 * left out, as if it were not in the log.
 */
export function digestOf(
  records: readonly RunRecord[],
  options: { now: Date; days?: number; linked?: ReadonlySet<string> },
): Digest {
  const asked = options.days;
  const days = Math.min(MAX_DIGEST_DAYS, Math.max(1, typeof asked === "number" && !Number.isNaN(asked) ? Math.round(asked) : DIGEST_DAYS));
  const to = options.now.getTime();
  const from = to - days * DAY_MS;
  const readings = records.flatMap((record) => readable(record) ?? []);

  const oldest = readings.reduce<Reading | undefined>((best, one) => (best === undefined || one.time < best.time ? one : best), undefined);
  const digest: Digest = {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    days,
    rows: [],
    quiet: 0,
    totals: { playlists: 0, passes: 0, added: 0, removed: 0, replaced: 0, failed: 0, conflicts: 0 },
  };
  if (oldest !== undefined && oldest.time > from) {
    digest.since = oldest.record.at;
  }

  const latest = new Map<string, Reading>();
  /** The time of the record each row's name came from. */
  const named = new Map<string, number>();
  const rows = new Map<string, DigestRow>();
  for (const one of readings) {
    if (one.time < from || one.time > to) {
      continue;
    }
    const { record } = one;
    const { result } = record;
    let row = rows.get(record.jobId);
    if (row === undefined) {
      row = {
        id: record.jobId, name: `Playlist ${record.jobId}`, kind: options.linked?.has(record.jobId) === true ? "linked" : "managed",
        passes: 0, ok: 0, failed: 0, paused: 0, conflicts: 0, added: 0, removed: 0, replaced: 0, tidyRemoved: 0, dismissed: 0, waiting: 0,
        last: { at: record.at, status: result.status },
      };
      rows.set(record.jobId, row);
    }
    row.passes += 1;
    if (typeof record.jobName === "string" && record.jobName !== "" && one.time >= (named.get(record.jobId) ?? -Infinity)) {
      named.set(record.jobId, one.time);
      row.name = record.jobName;
    }
    if (result.status === "ok" || result.status === "partial") {
      row.ok += 1;
    } else if (result.status === "failed") {
      row.failed += 1;
    } else if (result.status === "paused") {
      row.paused += 1;
    } else {
      row.conflicts += 1;
    }
    row.added += whole(result.added);
    row.removed += whole(result.removed);
    row.replaced += whole(result.replaced);
    row.tidyRemoved += whole(result.tidyRemoved);
    row.dismissed += whole(result.dismissed);
    const before = latest.get(record.jobId);
    if (before === undefined || one.time > before.time) {
      latest.set(record.jobId, one);
      row.waiting = whole(result.suggested);
      row.last = { at: record.at, status: result.status };
    }
  }

  const { totals } = digest;
  for (const row of rows.values()) {
    totals.playlists += 1;
    totals.passes += row.passes;
    totals.added += row.added;
    totals.removed += row.removed + row.tidyRemoved;
    totals.replaced += row.replaced;
    totals.failed += row.failed;
    totals.conflicts += row.conflicts;
    if (worthListing(row)) {
      digest.rows.push(row);
    } else {
      digest.quiet += 1;
    }
  }
  digest.rows.sort((a, b) => rank(a) - rank(b) || changed(b) - changed(a) || a.name.localeCompare(b.name));
  return digest;
}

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

/**
 * The row's text without its name, saying the state its latest pass left:
 * `28 passes, +12 -3 songs, 2 replaced; 1 failed (still failing); 4 suggestions waiting`.
 * A failure is `still failing` while the latest pass failed; `paused` only while
 * the latest pass paused it; `in conflict` while the latest pass is a conflict,
 * `was in conflict` once a later pass is not.
 */
export function rowLine(row: DigestRow): string {
  const main = [
    plural(row.passes, "pass"),
    songs(row.added, row.removed + row.tidyRemoved),
    row.replaced > 0 ? `${row.replaced} replaced` : undefined,
    row.dismissed > 0 ? `${row.dismissed} kept out` : undefined,
  ];
  const latest = row.last.status;
  const groups = [
    main.filter((part) => part !== undefined).join(", "),
    row.failed > 0 ? `${row.failed} failed${latest === "failed" ? " (still failing)" : ""}` : undefined,
    latest === "paused" ? "paused" : undefined,
    row.conflicts > 0 ? (latest === "conflict" ? "in conflict" : "was in conflict") : undefined,
    row.waiting > 0 ? `${plural(row.waiting, "suggestion")} waiting` : undefined,
  ];
  return groups.filter((part) => part !== undefined).join("; ");
}

function period(days: number): string {
  return days === 1 ? "the last day" : `the last ${days} days`;
}

/** `No scheduled pass ran in the last 7 days.` */
export function noPassLine(digest: Digest): string {
  return `No scheduled pass ran in ${period(digest.days)}.`;
}

/** The day of `iso` in this computer's zone, `2026-11-25`: how the command line and the weekly message write `since`. */
export function localDay(iso: string): string {
  const date = new Date(iso);
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** `3 more ran with nothing to report.` (the playlists that had passes and nothing to list). */
export function quietLine(digest: Digest): string {
  return `${digest.quiet} ${digest.rows.length > 0 ? "more " : ""}ran with nothing to report.`;
}

/** `In all: 2 playlists, 30 passes, +12 -3 songs.` */
export function totalsLine(digest: Digest): string {
  const { totals } = digest;
  const all = [
    plural(totals.playlists, "playlist"),
    plural(totals.passes, "pass"),
    songs(totals.added, totals.removed),
    totals.replaced > 0 ? `${totals.replaced} replaced` : undefined,
    totals.failed > 0 ? `${totals.failed} failed` : undefined,
    totals.conflicts > 0 ? `${totals.conflicts} in conflict` : undefined,
  ];
  return `In all: ${all.filter((part) => part !== undefined).join(", ")}.`;
}

/** The digest as text, with the lines that need attention after it. */
export function formatDigest(digest: Digest, attention: readonly string[] = []): string {
  const sections: string[] = [];
  if (digest.totals.passes === 0) {
    sections.push(noPassLine(digest));
  } else {
    const heading = `The last ${digest.days === 1 ? "day" : `${digest.days} days`}`;
    sections.push(digest.since === undefined ? heading : `${heading} (the log goes back to ${localDay(digest.since)})`);
    if (digest.rows.length > 0) {
      sections.push(digest.rows.map((row) => `${row.name}: ${rowLine(row)}`).join("\n"));
    }
    if (digest.quiet > 0) {
      sections.push(quietLine(digest));
    }
    sections.push(totalsLine(digest));
  }
  if (attention.length > 0) {
    sections.push(["Needs attention:", ...attention.map((line) => `- ${line}`)].join("\n"));
  }
  return sections.join("\n\n");
}

/**
 * The lines for what stands in the way: the standing notices a pass would
 * raise (failing or paused playlists, sign-ins, the Qobuz bundle, conflicts,
 * suggestions waiting, a failing backup), each in the wording of its message.
 */
export function attentionOf(notices: readonly Notice[]): string[] {
  return notices.filter((notice) => notice.standing).map((notice) => notice.text);
}
