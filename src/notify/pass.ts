/**
 * Telling the channels what a scheduled pass has to say. The facts come in
 * and the dependencies are given, so none of it touches a file or the network
 * itself; `src/cli.ts` binds the real ones. Nothing here throws: notifying
 * never changes the outcome of a pass.
 */

import { digestOf } from "../jobs/digest.js";
import type { RunRecord } from "../jobs/stores.js";
import type { RunSummary } from "../jobs/run-due.js";
import { digestDue, digestMessage, digestSlot, type DigestWhen } from "./digest.js";
import type { Message } from "./message.js";
import { desktopCommand, messageOf, TEST_MESSAGE } from "./message.js";
import { DEFAULT_NOTIFY, type Channel, type NotifyConfig, type NotifyState, type NotifyStateStore } from "./model.js";
import { noticesOf, type PassFacts } from "./notices.js";
import { afterFailure, RETRY_MS, toSend } from "./outbox.js";
import type { SendResult } from "./send.js";
import type { Preferences } from "../settings/preferences.js";
import { onceWarned as warnOnce } from "../settings/once-warned.js";

export interface NotifyDeps {
  /** May throw (an unreadable settings.json). */
  config(): { config: NotifyConfig; problems: string[] };
  state: NotifyStateStore;
  send(channels: readonly Channel[], message: Message): Promise<SendResult[]>;
  now(): Date;
  warn(line: string): void;
  /** Where this runs: a desktop channel cannot deliver everywhere. */
  platform: NodeJS.Platform;
  /**
   * What the weekly summary is made from; called only when one is due. Reads
   * what is kept and never runs a pass or calls the network. May throw. When
   * absent, no summary is ever sent.
   */
  /** The saved schedule choices, read at each pass; today's constants when absent. */
  schedule?: () => Pick<Preferences["schedule"], "digestWeekday" | "digestHour" | "remindDays" | "failuresBeforeNotice">;
  digest?: () => { records: RunRecord[]; linked: ReadonlySet<string>; attention: string[] };
}

const NOTHING = { sent: 0, results: [] as SendResult[] };

const DAY_MS = 24 * 60 * 60 * 1000;

const FAILING = "failing:";
const PAUSED = "paused:";

/** `state` with the digest's two fields set to these (undefined leaves one out) and `sent` as it is. */
function withDigest(state: NotifyState, digestAt: string | undefined, digestTriedAt?: string): NotifyState {
  return {
    sent: state.sent,
    ...(digestAt !== undefined && { digestAt }),
    ...(digestTriedAt !== undefined && { digestTriedAt }),
  };
}

/** When the weekly summary goes: the saved choice, or Monday 08:00 (undefined). */
function digestWhen(deps: NotifyDeps): DigestWhen | undefined {
  const own = deps.schedule?.();
  return own === undefined ? undefined : { weekday: own.digestWeekday, hour: own.digestHour };
}

/** The channels that can deliver here: a desktop channel needs a command on this platform. */
function deliverable(channels: readonly Channel[], platform: NodeJS.Platform): Channel[] {
  return channels.filter((channel) => channel.type !== "desktop" || desktopCommand(platform, TEST_MESSAGE) !== undefined);
}

/**
 * `config` that, once it has thrown, gives no channels until it reads again,
 * so an unreadable settings.json is warned of once, not at every pass (the
 * `serve` ticker passes every minute).
 */
export function onceWarned(config: NotifyDeps["config"]): NotifyDeps["config"] {
  return warnOnce(config, () => ({ config: { channels: [], events: { ...DEFAULT_NOTIFY.events } }, problems: [] }));
}

/**
 * Tell the channels what this pass has to say. Never throws; resolves when
 * done. The facts are gathered only once there is a channel, inside the guard.
 *
 * @param jobsStatus what the job runner said of this pass: a `busy` pass
 *   (another process holds the jobs lock) says nothing, since that one will.
 */
export async function notifyAfterPass(
  facts: () => PassFacts,
  deps: NotifyDeps,
  jobsStatus?: RunSummary["status"],
): Promise<{ sent: number; results: SendResult[] }> {
  if (jobsStatus === "busy") {
    return NOTHING;
  }
  let config: NotifyConfig;
  try {
    config = deps.config().config;
  } catch (error) {
    deps.warn(`Notifications skipped: ${(error as Error).message}`);
    return NOTHING;
  }
  const channels = deliverable(config.channels, deps.platform);
  if (channels.length === 0) {
    // ADR-0019: with no channel, nothing but the settings is read and nothing is written.
    return NOTHING;
  }
  if (!config.events.digest) {
    forgetDigest(deps);
  }
  const own = await tellOwn(facts, deps, config, channels);
  if (config.events.digest) {
    await tellDigest(deps, channels);
  }
  return own;
}

/** The pass's own notices, as they have always been told. */
async function tellOwn(
  facts: () => PassFacts,
  deps: NotifyDeps,
  config: NotifyConfig,
  channels: readonly Channel[],
): Promise<{ sent: number; results: SendResult[] }> {
  let gathered = false;
  try {
    const passFacts = facts();
    gathered = true;
    const ranOk = new Set(
      [...passFacts.jobs.reports, ...passFacts.links.reports]
        .filter((report) => report.result.status === "ok" || report.result.status === "partial")
        .map((report) => report.jobId),
    );
    const known = new Set([...passFacts.jobInfo.keys(), ...passFacts.links.all.map((link) => link.id)]);
    const before = deps.state.load();
    if (passFacts.jobs.status === "jobs-file-error" || passFacts.jobs.invalid.length > 0) {
      // Not every job could be read, so one missing here may still exist.
      for (const key of Object.keys(before.sent)) {
        for (const prefix of [FAILING, PAUSED]) {
          if (key.startsWith(prefix)) {
            known.add(key.slice(prefix.length));
          }
        }
      }
    }
    const now = deps.now();
    const own = deps.schedule?.();
    const remindMs = own === undefined ? undefined : own.remindDays * DAY_MS;
    const outbox = toSend(
      noticesOf(passFacts, own === undefined ? {} : { failuresBeforeTelling: own.failuresBeforeNotice }),
      config.events,
      before,
      now,
      ranOk,
      known,
      remindMs,
    );
    // Only `sent` is this step's: it is put into the state as it is by then, whatever else changed meanwhile.
    const keep = (sent: NotifyState["sent"]): void => {
      if (JSON.stringify(sent) !== JSON.stringify(before.sent)) {
        deps.state.update((fresh) => ({ ...fresh, sent }));
      }
    };
    const message = messageOf(outbox.send);
    if (message === undefined) {
      keep(outbox.state.sent);
      return NOTHING;
    }
    const results = await deps.send(channels, message);
    for (const result of results) {
      if (!result.ok) {
        deps.warn(`Could not notify ${result.name}: ${result.error ?? "failed"}`);
      }
    }
    const sent = results.filter((result) => result.ok && result.skipped !== true).length;
    keep((sent > 0 ? outbox.state : afterFailure(before, outbox, now, remindMs)).sent);
    return { sent, results };
  } catch (error) {
    deps.warn(`${gathered ? "Could not notify" : "Notifications skipped"}: ${(error as Error).message}`);
    return NOTHING;
  }
}

/**
 * What the weekly summary's step does to the state, decided from the state as
 * it is: forget its fields (the event is off), note the time (nothing usable
 * recorded), claim the send (`claim`: the try is recorded before anything is
 * gathered or sent), or nothing (undefined).
 */
function digestStep(state: NotifyState, on: boolean, now: Date, when?: DigestWhen): { next: NotifyState; claim: boolean } | undefined {
  if (!on) {
    return state.digestAt === undefined && state.digestTriedAt === undefined ? undefined : { next: withDigest(state, undefined), claim: false };
  }
  const due = digestDue(now, state, when);
  if (due === "wait") {
    return undefined;
  }
  if (due === "note") {
    return { next: withDigest(state, now.toISOString()), claim: false };
  }
  const tried = state.digestTriedAt === undefined ? NaN : now.getTime() - Date.parse(state.digestTriedAt);
  if (tried >= 0 && tried < RETRY_MS) {
    return undefined;
  }
  return { next: withDigest(state, state.digestAt, now.toISOString()), claim: true };
}

/**
 * Take the digest's step in one update of the state, re-deciding it from the
 * state inside the update: so of two processes passing at once only one
 * claims the send. A look first, without the lock, spares the lock at the
 * passes (most of them) where there is nothing to do. True when this process
 * claimed the send. May throw (the lock cannot be taken).
 */
function takeDigestStep(deps: NotifyDeps, on: boolean, now: Date): boolean {
  const when = digestWhen(deps);
  if (digestStep(deps.state.load(), on, now, when) === undefined) {
    return false;
  }
  let claim = false;
  deps.state.update((fresh) => {
    const step = digestStep(fresh, on, now, when);
    claim = step?.claim === true;
    return step?.next ?? fresh;
  });
  return claim;
}

/**
 * The event is off: forget when the summary was last sent or tried, so
 * switching it on again notes the time rather than sending at once. A read,
 * and a write only when a stamp is left. Never throws.
 */
function forgetDigest(deps: NotifyDeps): void {
  if (deps.digest === undefined) {
    return;
  }
  try {
    takeDigestStep(deps, false, deps.now());
  } catch (error) {
    deps.warn(`The weekly summary was skipped: ${(error as Error).message}`);
  }
}

/**
 * The weekly summary, a step of its own after the pass's: whatever that did,
 * this runs, and whatever this does leaves it as it was. It changes only the
 * digest's fields, each time in one update of the state as it is then. Once
 * the send is claimed, a failed send or a throw leaves the claim, so the next
 * try (and the next warning) is at least {@link RETRY_MS} later.
 */
async function tellDigest(deps: NotifyDeps, channels: readonly Channel[]): Promise<void> {
  if (deps.digest === undefined) {
    return;
  }
  try {
    const now = deps.now();
    if (!takeDigestStep(deps, true, now)) {
      return;
    }
    const slot = digestSlot(now, digestWhen(deps)).toISOString();
    const sent = (): void => void deps.state.update((fresh) => withDigest(fresh, slot));
    const { records, linked, attention } = deps.digest();
    const message = digestMessage(digestOf(records, { now, linked }), attention);
    if (message === undefined) {
      sent(); // no pass and nothing needs attention: nothing to say this week
      return;
    }
    const results = await deps.send(channels, message);
    for (const result of results) {
      if (!result.ok) {
        deps.warn(`Could not notify ${result.name}: ${result.error ?? "failed"}`);
      }
    }
    if (results.some((result) => result.ok && result.skipped !== true)) {
      sent();
    }
  } catch (error) {
    deps.warn(`The weekly summary was skipped: ${(error as Error).message}`);
  }
}
