/**
 * What a scheduled pass does about the snapshots, and a capture made at once.
 * The model is `runUpkeep` (ADR-0020): with snapshots off, or on and not due,
 * nothing is read beyond the settings; it never throws; and it says what went
 * wrong once a kind of breakage, not at every pass.
 */

import type { SnapshotStore } from "../cli/snapshot-store.js";
import type { HistoryEntry } from "../features/history.js";
import { labelOf } from "../services/errors.js";
import type { ServiceName } from "../services/names.js";
import { captureService, lineOf, type CaptureClient, type CaptureOutcome, type ServiceSeen } from "./capture.js";
import type { ListKey } from "./model.js";
import type { ThinKeep } from "./thin.js";
import type { SnapshotsConfig } from "./settings.js";
import { belongsTo, isDue, type ServiceRun, type SnapshotsState } from "./state.js";

export interface SnapshotsDeps {
  /** May throw (an unreadable settings.json). */
  config(): { config?: SnapshotsConfig; problems: string[] };
  state: {
    load(): SnapshotsState;
    /** Applies `change` to the state as the file holds it now, atomically. */
    update(change: (state: SnapshotsState) => SnapshotsState): SnapshotsState;
  };
  store: SnapshotStore;
  /** The services that are connected, each as it is read. */
  services(): Promise<CaptureClient[]>;
  /** What crosstune wrote, from History; read only when a capture changed something. */
  history(): readonly HistoryEntry[];
  /** Takes the one capture at a time across processes; undefined while another holds it. */
  lock(): { release(): void } | undefined;
  now(): Date;
  warn(line: string): void;
  /** How long versions are kept (the saved preferences); the default keep without it. */
  keep?(): ThinKeep;
}

/** What the caller keeps for the life of the process. */
export interface SnapshotsMemo {
  /** Epoch milliseconds before which no scheduled capture is attempted. */
  notBefore?: number;
  /** A capture is running in this process. */
  running?: boolean;
  /** The kinds of breakage already warned of. */
  warned?: Set<string>;
}

/** A list that changed, or was deleted, with nothing in History to say crosstune did it. */
export interface OutsideList {
  key: ListKey;
  name: string;
  deleted?: true;
}

export interface PassResult {
  ran: boolean;
  /** When the capture ran (what its versions are dated); absent when it did not. */
  at?: string;
  outside: OutsideList[];
  outcomes: CaptureOutcome[];
}

/** How long a pass that no service answered, or that failed, is left alone. */
export const RETRY_MS = 15 * 60 * 1000;

const nothing = (): PassResult => ({ ran: false, outside: [], outcomes: [] });

function warnOnce(deps: Pick<SnapshotsDeps, "warn">, memo: SnapshotsMemo, kind: string, line: string): void {
  const warned = (memo.warned ??= new Set());
  if (warned.has(kind)) {
    return;
  }
  warned.add(kind);
  try {
    deps.warn(line);
  } catch {
    // Nothing may escape.
  }
}

function sliceOf(state: SnapshotsState, service: ServiceName): ServiceSeen {
  const pick = <T>(map: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(map).filter(([key]) => belongsTo(key, service)));
  const run = state.services[service];
  return {
    seen: pick(state.seen),
    pendingEmpty: pick(state.pendingEmpty),
    ...(run?.account !== undefined && { account: run.account }),
    ...(run?.largeAbsenceSince !== undefined && { largeAbsenceSince: run.largeAbsenceSince }),
  };
}

function replaced<T>(map: Record<string, T>, service: ServiceName, part: Record<string, T>): Record<string, T> {
  return { ...Object.fromEntries(Object.entries(map).filter(([key]) => !belongsTo(key, service))), ...part };
}

function runOf(outcome: CaptureOutcome, at: string, memory: ServiceSeen): ServiceRun {
  return {
    at,
    ok: outcome.ok,
    read: outcome.read,
    changed: outcome.changed,
    deleted: outcome.deleted,
    failed: outcome.failed.length,
    ...(outcome.error !== undefined && { error: outcome.error }),
    ...(memory.account !== undefined && { account: memory.account }),
    ...(memory.largeAbsenceSince !== undefined && { largeAbsenceSince: memory.largeAbsenceSince }),
  };
}

/** How long after a capture in which no service answered the next is tried, and after how many such captures in a row it is longer. */
function retryAfter(failures: number): number {
  return failures >= 4 ? LONGEST_WAIT_MS : RETRY_MS;
}

const LONGEST_WAIT_MS = 6 * 3_600_000;

/** Keep that a capture found no service to read, and when to try again. */
function keepFailure(deps: SnapshotsDeps, now: Date): void {
  deps.state.update((fresh) => {
    const failures = (fresh.failures ?? 0) + 1;
    return { ...fresh, failures, retryAt: new Date(now.getTime() + retryAfter(failures)).toISOString() };
  });
}

function tell(deps: SnapshotsDeps, memo: SnapshotsMemo, outcome: CaptureOutcome): void {
  const label = labelOf(outcome.service);
  const unread = `read:${outcome.service}`;
  const lists = `lists:${outcome.service}`;
  const warned = (memo.warned ??= new Set());
  if (!outcome.ok) {
    warnOnce(deps, memo, unread, `Snapshots: ${label} could not be read (${outcome.error ?? "unknown error"}).`);
  } else {
    warned.delete(unread);
  }
  // A note warned of is warned of again if it clears and comes back.
  const prefix = `note:${outcome.service}:`;
  for (const kind of [...warned].filter((candidate) => candidate.startsWith(prefix))) {
    if (!outcome.notes.some((note) => `${prefix}${note}` === kind)) {
      warned.delete(kind);
    }
  }
  for (const note of outcome.notes) {
    warnOnce(deps, memo, `${prefix}${note}`, `Snapshots: ${label}: ${note}`);
  }
  const first = outcome.failed[0];
  if (first === undefined) {
    warned.delete(lists);
  } else {
    warnOnce(deps, memo, lists, `Snapshots: ${outcome.failed.length} ${label} list${outcome.failed.length === 1 ? "" : "s"} could not be kept (${first.error}).`);
  }
}

async function capture(deps: SnapshotsDeps, memo: SnapshotsMemo): Promise<PassResult> {
  const now = deps.now();
  const at = now.toISOString();
  const clients = await deps.services();
  if (clients.length === 0) {
    keepFailure(deps, now);
    return nothing();
  }
  const before = deps.state.load();
  // History is read once for the whole capture, whichever services change.
  let history: { entries: readonly HistoryEntry[] } | { error: unknown } | undefined;
  const historyOnce = (): readonly HistoryEntry[] => {
    if (history === undefined) {
      try {
        history = { entries: deps.history() };
      } catch (error) {
        history = { error };
      }
    }
    if ("error" in history) {
      throw history.error;
    }
    return history.entries;
  };
  const outcomes: CaptureOutcome[] = [];
  const kept = new Map<ServiceName, ServiceSeen>();
  for (const client of clients) {
    const slice = sliceOf(before, client.service);
    let result: { outcome: CaptureOutcome; seen: ServiceSeen };
    try {
      result = await captureService(client, deps.store, slice, now, { history: historyOnce, clock: deps.now, ...(deps.keep !== undefined && { keep: deps.keep }) });
    } catch (error) {
      result = { outcome: { service: client.service, ok: false, read: 0, changed: 0, deleted: 0, failed: [], error: lineOf(error), touched: [], outside: [], notes: [] }, seen: slice };
    }
    outcomes.push(result.outcome);
    kept.set(client.service, result.seen);
    tell(deps, memo, result.outcome);
  }
  deps.state.update((fresh) => {
    const next: SnapshotsState = { ...fresh, services: { ...fresh.services }, seen: fresh.seen, pendingEmpty: fresh.pendingEmpty };
    // A service refused for being another account's answered: that capture ran, and is not retried every 15 minutes.
    if (outcomes.some((outcome) => outcome.ok || outcome.refused === true)) {
      next.lastRunAt = at;
      delete next.retryAt;
      delete next.failures;
    } else {
      next.failures = (fresh.failures ?? 0) + 1;
      next.retryAt = new Date(now.getTime() + retryAfter(next.failures)).toISOString();
    }
    for (const outcome of outcomes) {
      const part = kept.get(outcome.service) as ServiceSeen;
      next.services[outcome.service] = runOf(outcome, at, part);
      next.seen = replaced(next.seen, outcome.service, part.seen);
      next.pendingEmpty = replaced(next.pendingEmpty, outcome.service, part.pendingEmpty);
    }
    return next;
  });
  return { ran: true, at, outside: outcomes.flatMap((outcome) => outcome.outside), outcomes };
}

/**
 * Capture every connected service now, whatever the schedule, and keep what it
 * leaves in the state.
 *
 * @param stillDue asked once the lock is held; when it says no, nothing is read.
 * @returns undefined, having read nothing, while another capture holds the lock
 * (in this process or another); `ran: false` when no service is connected.
 * @throws whatever reading the services or keeping the state throws.
 */
export async function captureNow(deps: SnapshotsDeps, memo: SnapshotsMemo = {}, stillDue: () => boolean = () => true): Promise<PassResult | undefined> {
  if (memo.running === true) {
    return undefined;
  }
  memo.running = true;
  try {
    const lock = deps.lock();
    if (lock === undefined) {
      return undefined;
    }
    try {
      // Another process may have captured since the caller looked: the lock is what settles it.
      return stillDue() ? await capture(deps, memo) : nothing();
    } finally {
      lock.release();
    }
  } finally {
    memo.running = false;
  }
}

/**
 * The scheduled pass's capture, when it is due. Never throws.
 *
 * @param jobsStatus what the job runner said: a `busy` pass leaves the capture to the one that holds the lock.
 * @param memo kept by the caller for the life of the process.
 */
export async function runSnapshots(deps: SnapshotsDeps, jobsStatus?: string, memo: SnapshotsMemo = {}): Promise<PassResult> {
  if (jobsStatus === "busy") {
    return nothing();
  }
  try {
    if (memo.running === true || (memo.notBefore !== undefined && deps.now().getTime() < memo.notBefore)) {
      return nothing();
    }
    const { config } = deps.config();
    if (config === undefined) {
      return nothing();
    }
    const due = (): boolean => {
      const state = deps.state.load();
      const now = deps.now();
      // A retry time more than the longest wait ahead is a clock that was ahead: it blocks nothing.
      const retry = state.retryAt === undefined ? NaN : Date.parse(state.retryAt);
      const waiting = now.getTime() < retry && retry - now.getTime() <= LONGEST_WAIT_MS;
      return !waiting && isDue(state.lastRunAt, config.schedule, now);
    };
    if (!due()) {
      return nothing();
    }
    const result = await captureNow(deps, memo, due);
    if (result === undefined) {
      return nothing();
    }
    if (result.outcomes.some((outcome) => outcome.ok || outcome.refused === true)) {
      delete memo.notBefore;
    } else {
      memo.notBefore = deps.now().getTime() + RETRY_MS;
    }
    return result;
  } catch (error) {
    try {
      memo.notBefore = deps.now().getTime() + RETRY_MS;
    } catch {
      // The clock is the one thing that may not be asked again.
    }
    warnOnce(deps, memo, "run", `Snapshots skipped: ${lineOf(error)}`);
    return nothing();
  }
}
