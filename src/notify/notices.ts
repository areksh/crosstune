/**
 * What one scheduled pass has to say, as notices with stable keys. Pure: the
 * facts come in, the notices go out; `outbox.ts` decides which are sent.
 */

import { describeChanges } from "../jobs/format.js";
import type { JobNotify, RunResultSummary } from "../jobs/model.js";
import type { JobRunReport, RunSummary } from "../jobs/run-due.js";
import type { GlobalFlags } from "../jobs/stores.js";
import { labelOf } from "../services/errors.js";
import { SERVICES, type ServiceName } from "../services/names.js";
import type { EventName } from "./model.js";

export interface PassFacts {
  /** What the job runner returned. */
  jobs: RunSummary;
  /** Per job id that exists: its notify choice (absent: everything) and its failures in a row after this pass. */
  jobInfo: ReadonlyMap<string, { name: string; notify?: JobNotify; failures: number }>;
  /** Linked playlists: this pass's reports, every link (id, name, failures in a row, whether in conflict), and services that blocked them. */
  links: {
    reports: JobRunReport[];
    all: { id: string; name: string; failures: number; inConflict: boolean }[];
    blocked: { service: ServiceName; message: string }[];
  };
  flags: GlobalFlags;
  accounts: { service: ServiceName; endsSoon: boolean; endsAt?: number }[];
}

export type NoticeKind = "changes" | "failing" | "recovered" | "sign-in" | "bundle" | "ends-soon" | "conflict";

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

function madeChanges(result: RunResultSummary): boolean {
  return [result.added, result.removed, result.replaced, result.tidyRemoved, result.suggested].some((n) => (n ?? 0) > 0);
}

function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function noticesOf(facts: PassFacts): Notice[] {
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
        text: `${report.name}: ${describeChanges(result)}`,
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

  // Failing for a while.
  const failing = (id: string, name: string, failures: number): void => {
    const report = [...facts.jobs.reports, ...facts.links.reports].find(
      (candidate) => candidate.jobId === id && candidate.result.status === "failed",
    );
    notices.push({
      key: `failing:${id}`,
      kind: "failing",
      event: "failures",
      standing: true,
      urgent: true,
      text: `${name} has failed ${failures} times in a row: ${report?.result.error ?? "see the Jobs page"}`,
      subject: { id, name },
    });
  };
  for (const [id, info] of facts.jobInfo) {
    if (info.failures >= FAILURES_BEFORE_TELLING && info.notify !== "off") {
      failing(id, info.name, info.failures);
    }
  }
  for (const link of facts.links.all) {
    if (link.failures >= FAILURES_BEFORE_TELLING) {
      failing(link.id, link.name, link.failures);
    }
  }

  // Sign-ins, once per service.
  const needing = new Set<ServiceName>([
    ...(facts.flags.needsSignIn !== undefined ? (["qobuz"] as const) : []),
    ...SERVICES.filter((service) => facts.flags.signIn?.[service] !== undefined),
    ...facts.links.blocked.map((entry) => entry.service),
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
  if (facts.flags.bundleBroken !== undefined) {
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
    if (account.endsSoon) {
      notices.push({
        key: `ends-soon:${account.service}`,
        kind: "ends-soon",
        event: "signIn",
        standing: true,
        urgent: false,
        text:
          account.endsAt === undefined
            ? `Your ${labelOf(account.service)} sign-in ends soon; sign in again.`
            : `Your ${labelOf(account.service)} sign-in ends on ${utcDate(account.endsAt)}; sign in again before then.`,
      });
    }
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

  return [...notices.filter((notice) => notice.urgent), ...notices.filter((notice) => !notice.urgent)];
}
