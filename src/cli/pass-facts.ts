/**
 * What a scheduled pass did and what stands, read from the config folder for
 * `noticesOf`; and the standing problems alone (`standingAttention`), as
 * `jobs digest`, the weekly summary and `doctor` list them. Only reads: no
 * pass is run, no lock is taken, nothing is written and nothing is sent.
 */

import { isAbsolute } from "node:path";

import type { Accounts } from "../accounts/accounts.js";
import { readBackupConfig } from "../backup/model.js";
import { failedServices } from "../backup/plan.js";
import { attentionOf } from "../jobs/digest.js";
import type { JobRunReport, RunSummary } from "../jobs/run-due.js";
import { noticesOf, signInFacts, type JobInfo, type PassFacts } from "../notify/notices.js";
import type { LinkState } from "../sync/model.js";
import type { Link, LinksSummary } from "../sync/runner.js";
import { fileGlobalStore, fileJobStateStore, fileJobStore } from "./job-store.js";
import { fileLinkStateStore, fileLinkStore } from "./link-store.js";
import { fileSettings } from "./settings-store.js";
import { fileUpkeepState } from "./upkeep-store.js";

/** The linked playlists with their state, as `LinksService.list` gives them. */
export interface LinkList {
  list(): { links: readonly { link: Pick<Link, "id" | "name">; state: Pick<LinkState, "consecutiveFailures" | "conflicts"> }[] };
}

/** What a run of the due links did. */
export interface LinksRunFacts {
  reports: JobRunReport[];
  blocked: NonNullable<LinksSummary["blocked"]>[];
}

/** What the pass did and what stands, read after it, for `noticesOf`. */
export function passFacts(
  dir: string,
  jobs: RunSummary,
  linksRun: LinksRunFacts,
  links: LinkList,
  accounts: Pick<Accounts, "signInEnds">,
  snapshots?: PassFacts["snapshots"],
  options: { signInWarnMs?: number } = {},
): PassFacts {
  const jobInfo = new Map<string, JobInfo>();
  try {
    const states = fileJobStateStore(dir);
    for (const job of fileJobStore(dir).load().file.jobs) {
      const info: JobInfo = { name: job.name, ...(job.notify !== undefined && { notify: job.notify }), failures: 0, suggestions: 0, paused: false };
      try {
        const state = states.load(job.id);
        info.failures = state.consecutiveFailures;
        info.suggestions = state.suggestions.length;
        info.paused = state.paused?.reason === "playlist-deleted";
        if (state.lastResult?.similarStale === true) {
          info.similarStale = true;
        }
      } catch {
        // An unreadable state counts as nothing to tell.
      }
      jobInfo.set(job.id, info);
    }
  } catch {
    // An unreadable jobs file: nothing to say about jobs that ran.
  }
  return {
    jobs,
    jobInfo,
    links: {
      reports: linksRun.reports,
      all: links.list().links.map(({ link, state }) => ({
        id: link.id,
        name: link.name,
        failures: state.consecutiveFailures ?? 0,
        inConflict: state.conflicts.length > 0,
      })),
      blocked: linksRun.blocked,
    },
    flags: fileGlobalStore(dir).load(),
    accounts: signInFacts(accounts.signInEnds(), Date.now(), options.signInWarnMs),
    ...backupFact(dir),
    ...(snapshots !== undefined && { snapshots }),
  };
}

/**
 * What stands in the way, as lines: the standing notices a pass with nothing
 * to report would raise, from what is saved (no sign-in, no network).
 */
export function standingAttention(
  dir: string,
  accounts: Pick<Accounts, "signInEnds">,
  links: LinkList,
  options: { signInWarnMs?: number; failuresBeforeTelling?: number } = {},
): string[] {
  const idle: RunSummary = { status: "nothing-due", reports: [], invalid: [] };
  const facts = passFacts(dir, idle, { reports: [], blocked: [] }, links, accounts, undefined, options);
  return attentionOf(noticesOf(facts, options));
}

/** The linked playlists and their state, read from their files (and nothing else). */
export function linksOnDisk(dir: string): LinkList {
  return {
    list: () => {
      const state = fileLinkStateStore(dir);
      return { links: fileLinkStore(dir).load().links.map((link) => ({ link, state: state.load(link.id) })) };
    },
  };
}

/** The scheduled backup's failures in a row, whole and per service; nothing when none is set up or the state cannot be read. */
function backupFact(dir: string): Pick<PassFacts, "backup"> {
  try {
    if (readBackupConfig(fileSettings(dir).section("backup").read(), isAbsolute).config === undefined) {
      return {};
    }
    const backup = fileUpkeepState(dir).load().backup;
    return typeof backup?.failures === "number" ? { backup: { failures: backup.failures, failedServices: failedServices(backup) } } : {};
  } catch {
    return {};
  }
}
