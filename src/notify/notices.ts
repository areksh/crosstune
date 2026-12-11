/**
 * What one scheduled pass has to say, as notices with stable keys. Pure: the
 * facts come in, the notices go out; `outbox.ts` decides which are sent.
 */

import { SIGN_IN_WARN_MS } from "../accounts/accounts.js";
import { TELL_AFTER_FAILURES } from "../backup/plan.js";
import { describeChanges } from "../jobs/format.js";
import type { JobNotify, RunResultSummary } from "../jobs/model.js";
import type { JobRunReport, RunSummary } from "../jobs/run-due.js";
import type { GlobalFlags } from "../jobs/stores.js";
import type { LinksSummary } from "../sync/runner.js";
import { labelOf } from "../services/errors.js";
import { SERVICES, type ServiceName } from "../services/names.js";
import type { ListKey } from "../snapshots/model.js";
import type { EventName } from "./model.js";

/** A managed playlist as it stands after a pass. */
export interface JobInfo {
  name: string;
  /** Absent: everything. */
  notify?: JobNotify;
  /** Failures in a row. */
  failures: number;
  /** Suggestions waiting for the user. */
  suggestions: number;
  /** Paused because its playlist was deleted or cannot be read. */
  paused: boolean;
  /** The last run used the similar artists it already had (kept in its state, so it stands between passes). */
  similarStale?: true;
}

export interface PassFacts {
  /** What the job runner returned. */
  jobs: RunSummary;
  /** Per job id that exists. */
  jobInfo: ReadonlyMap<string, JobInfo>;
  /** Linked playlists: this pass's reports, every link (id, name, failures in a row, whether in conflict), and services that blocked them. */
  links: {
    reports: JobRunReport[];
    all: { id: string; name: string; failures: number; inConflict: boolean }[];
    blocked: NonNullable<LinksSummary["blocked"]>[];
  };
  flags: GlobalFlags;
  /** Each saved sign-in that is known to end; `ended` once it has. */
  accounts: { service: ServiceName; endsSoon: boolean; endsAt?: number; ended?: boolean }[];
  /**
   * The scheduled backup, when there is one: whole runs that failed in a row,
   * and the services whose backup failed twice running or more.
   */
  backup?: { failures: number; failedServices: ServiceName[] };
  /** What this pass's capture of the lists found: lists changed, or deleted, with no History entry to say crosstune did it. */
  snapshots?: { at: string; outside: { key: ListKey; name: string; deleted?: true }[] };
}

export type NoticeKind =
  | "changes"
  | "suggestions"
  | "failing"
  | "similar"
  | "paused"
  | "recovered"
  | "sign-in"
  | "bundle"
  | "ends-soon"
  | "conflict"
  | "backup"
  | "outside";

export interface Notice {
  key: string;
  kind: NoticeKind;
  event: EventName;
  text: string;
  urgent: boolean;
  /** A problem that lasts: told when it appears and again after a week, not every pass. */
  standing: boolean;
  subject?: { id: string; name: string };
}

/** Failures in a row before anyone is told. */
export const FAILURES_BEFORE_TELLING = 3;

/** Suggestions are not counted: those still waiting are found again at every run, and told as their own notice. */
function madeChanges(result: RunResultSummary): boolean {
  return [result.added, result.removed, result.replaced, result.tidyRemoved].some((n) => (n ?? 0) > 0);
}

function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The facts about the saved sign-ins that end, at `now` (ms). */
export function signInFacts(ends: readonly { service: ServiceName; endsAt: number }[], now: number, warnMs: number = SIGN_IN_WARN_MS): PassFacts["accounts"] {
  return ends.map(({ service, endsAt }) => ({
    service,
    endsAt,
    endsSoon: endsAt - now < warnMs,
    ...(endsAt <= now && { ended: true }),
  }));
}

function backupFailure(backup: NonNullable<PassFacts["backup"]>): string | undefined {
  if (backup.failures >= TELL_AFTER_FAILURES) {
    return "The scheduled backup has failed; see crosstune for why.";
  }
  if (backup.failedServices.length === 0) {
    return undefined;
  }
  const labels = backup.failedServices.map(labelOf);
  const names = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  return `The scheduled backup of ${names} failed; see crosstune for why.`;
}

/** How many lists are named before "and n more". */
const NAMED_LISTS = 3;

/** A list as a person says it: a playlist by its name, a favourites list with its service. */
function listName(list: { key: ListKey; name: string }): string {
  // A name comes from a service: control characters become spaces and it stays on one line.
  const name = list.name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  return list.key.kind === "playlist" ? name : `${name} on ${labelOf(list.key.service)}`;
}

/** One notice for the lists this pass's capture found changed outside crosstune; none when there are none. */
function outsideNotice(snapshots: NonNullable<PassFacts["snapshots"]>): Notice | undefined {
  const { outside } = snapshots;
  const first = outside[0];
  if (first === undefined) {
    return undefined;
  }
  const names = outside.slice(0, NAMED_LISTS).map(listName);
  const more = outside.length - names.length;
  const who =
    more > 0
      ? `${names.join(", ")} and ${more} more`
      : names.length === 1
        ? (names[0] as string)
        : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const text = outside.length === 1 && first.deleted === true ? `${who} was deleted outside crosstune.` : `${who} changed outside crosstune.`;
  return { key: `outside:${snapshots.at}`, kind: "outside", event: "outside", standing: false, urgent: false, text };
}

export function noticesOf(facts: PassFacts, options: { failuresBeforeTelling?: number } = {}): Notice[] {
  const failuresBeforeTelling = options.failuresBeforeTelling ?? FAILURES_BEFORE_TELLING;
  const notices: Notice[] = [];

  // Changes: a managed playlist's (unless it asked for less), then a link's.
  const changed = (report: JobRunReport, notify: JobNotify | undefined): void => {
    const { result } = report;
    if ((result.status === "ok" || result.status === "partial") && notify === undefined && madeChanges(result)) {
      notices.push({
        key: `changes:${report.jobId}:${result.at}`,
        kind: "changes",
        event: "changes",
        standing: false,
        urgent: false,
        text: `${report.name}: ${describeChanges({ ...result, suggested: 0 })}`,
        subject: { id: report.jobId, name: report.name },
      });
    }
  };
  for (const report of facts.jobs.reports) {
    changed(report, facts.jobInfo.get(report.jobId)?.notify);
  }
  for (const report of facts.links.reports) {
    changed(report, undefined);
  }

  // Suggestions waiting: told once and then weekly while they wait.
  for (const [id, info] of facts.jobInfo) {
    if (info.suggestions > 0 && info.notify === undefined) {
      notices.push({
        key: `suggestions:${id}`,
        kind: "suggestions",
        event: "changes",
        standing: true,
        urgent: false,
        text: `${info.name} has ${plural(info.suggestions, "suggestion")} waiting.`,
        subject: { id, name: info.name },
      });
    }
  }

  // Failing for a while. The error's own text is left out: it can hold ids,
  // addresses with query strings and the home directory's path, and the
  // message goes to someone else's server.
  const failing = (id: string, name: string, failures: number): void => {
    notices.push({
      key: `failing:${id}`,
      kind: "failing",
      event: "failures",
      standing: true,
      urgent: true,
      text: `${name} has failed ${failures} times in a row; see crosstune for why.`,
      subject: { id, name },
    });
  };
  for (const [id, info] of facts.jobInfo) {
    if (info.failures >= failuresBeforeTelling && info.notify !== "off") {
      failing(id, info.name, info.failures);
    }
  }
  // A managed playlist whose last run used the similar artists it already had.
  // As above, the error's text is left out.
  for (const [id, info] of facts.jobInfo) {
    if (info.similarStale === true && info.notify !== "off") {
      notices.push({
        key: `similar:${id}`,
        kind: "similar",
        event: "failures",
        standing: true,
        urgent: false,
        text: `${info.name}: similar artists could not be refreshed, so it is using the list it had.`,
        subject: { id, name: info.name },
      });
    }
  }
  for (const [id, info] of facts.jobInfo) {
    if (info.paused && info.notify !== "off") {
      notices.push({
        key: `paused:${id}`,
        kind: "paused",
        event: "failures",
        standing: true,
        urgent: true,
        text: `${info.name} is paused: its playlist was deleted or cannot be read. Resume or remove it in crosstune.`,
        subject: { id, name: info.name },
      });
    }
  }
  for (const link of facts.links.all) {
    if (link.failures >= failuresBeforeTelling) {
      failing(link.id, link.name, link.failures);
    }
  }

  // Sign-ins, once per service.
  const needing = new Set<ServiceName>([
    ...(facts.flags.needsSignIn !== undefined ? (["qobuz"] as const) : []),
    ...SERVICES.filter((service) => facts.flags.signIn?.[service] !== undefined),
    ...facts.links.blocked.filter((entry) => entry.reason === "needs-sign-in").map((entry) => entry.service),
  ]);
  for (const service of SERVICES.filter((candidate) => needing.has(candidate))) {
    notices.push({
      key: `sign-in:${service}`,
      kind: "sign-in",
      event: "signIn",
      standing: true,
      urgent: true,
      text: `${labelOf(service)} needs you to sign in again.`,
    });
  }
  if (facts.flags.bundleBroken !== undefined || facts.links.blocked.some((entry) => entry.reason === "bundle-broken")) {
    notices.push({
      key: "bundle:qobuz",
      kind: "bundle",
      event: "signIn",
      standing: true,
      urgent: true,
      text: "Qobuz changed its web player; crosstune needs updating before its Qobuz playlists can run.",
    });
  }
  for (const account of facts.accounts) {
    if (!account.endsSoon) {
      continue;
    }
    const label = labelOf(account.service);
    let text = `Your ${label} sign-in ends soon; sign in again.`;
    if (account.ended === true) {
      text = `Your ${label} sign-in has ended; sign in again.`;
    } else if (account.endsAt !== undefined) {
      text = `Your ${label} sign-in ends on ${utcDate(account.endsAt)}; sign in again before then.`;
    }
    notices.push({
      key: `ends-soon:${account.service}`,
      kind: "ends-soon",
      event: "signIn",
      standing: true,
      urgent: account.ended === true,
      text,
    });
  }

  for (const link of facts.links.all) {
    if (link.inConflict) {
      notices.push({
        key: `conflict:${link.id}`,
        kind: "conflict",
        event: "conflicts",
        standing: true,
        urgent: true,
        text: `${link.name}: its copies disagree. Nothing is written until you settle it in crosstune.`,
        subject: { id: link.id, name: link.name },
      });
    }
  }

  const backupText = facts.backup === undefined ? undefined : backupFailure(facts.backup);
  if (backupText !== undefined) {
    notices.push({ key: "backup", kind: "backup", event: "failures", standing: true, urgent: true, text: backupText });
  }

  const outside = facts.snapshots === undefined ? undefined : outsideNotice(facts.snapshots);
  if (outside !== undefined) {
    notices.push(outside);
  }

  return [...notices.filter((notice) => notice.urgent), ...notices.filter((notice) => !notice.urgent)];
}
