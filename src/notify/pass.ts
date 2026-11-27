/**
 * Telling the channels what a scheduled pass has to say. The facts come in
 * and the dependencies are given, so none of it touches a file or the network
 * itself; `src/cli.ts` binds the real ones. Nothing here throws: notifying
 * never changes the outcome of a pass.
 */

import type { RunSummary } from "../jobs/run-due.js";
import type { Message } from "./message.js";
import { desktopCommand, messageOf, TEST_MESSAGE } from "./message.js";
import { DEFAULT_NOTIFY, type Channel, type NotifyConfig, type NotifyState, type NotifyStateStore } from "./model.js";
import { noticesOf, type PassFacts } from "./notices.js";
import { afterFailure, toSend } from "./outbox.js";
import type { SendResult } from "./send.js";

export interface NotifyDeps {
  /** May throw (an unreadable settings.json). */
  config(): { config: NotifyConfig; problems: string[] };
  state: NotifyStateStore;
  send(channels: readonly Channel[], message: Message): Promise<SendResult[]>;
  now(): Date;
  warn(line: string): void;
  /** Where this runs: a desktop channel cannot deliver everywhere. */
  platform: NodeJS.Platform;
}

const NOTHING = { sent: 0, results: [] as SendResult[] };

const FAILING = "failing:";
const PAUSED = "paused:";

function sameState(a: NotifyState, b: NotifyState): boolean {
  return JSON.stringify(a.sent) === JSON.stringify(b.sent);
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
  let warned = false;
  return () => {
    try {
      const read = config();
      warned = false;
      return read;
    } catch (error) {
      if (warned) {
        return { config: { channels: [], events: { ...DEFAULT_NOTIFY.events } }, problems: [] };
      }
      warned = true;
      throw error;
    }
  };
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
    return NOTHING;
  }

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
    const outbox = toSend(noticesOf(passFacts), config.events, before, now, ranOk, known);
    const message = messageOf(outbox.send);
    if (message === undefined) {
      if (!sameState(before, outbox.state)) {
        deps.state.save(outbox.state);
      }
      return NOTHING;
    }
    const results = await deps.send(channels, message);
    for (const result of results) {
      if (!result.ok) {
        deps.warn(`Could not notify ${result.name}: ${result.error ?? "failed"}`);
      }
    }
    const sent = results.filter((result) => result.ok && result.skipped !== true).length;
    const after = sent > 0 ? outbox.state : afterFailure(before, outbox, now);
    if (!sameState(before, after)) {
      deps.state.save(after);
    }
    return { sent, results };
  } catch (error) {
    deps.warn(`${gathered ? "Could not notify" : "Notifications skipped"}: ${(error as Error).message}`);
    return NOTHING;
  }
}
