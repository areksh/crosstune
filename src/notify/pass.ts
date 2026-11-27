/**
 * Telling the channels what a scheduled pass has to say. The facts come in
 * and the dependencies are given, so none of it touches a file or the network
 * itself; `src/cli.ts` binds the real ones. Nothing here throws: notifying
 * never changes the outcome of a pass.
 */

import type { Message } from "./message.js";
import { messageOf } from "./message.js";
import type { Channel, NotifyConfig, NotifyState, NotifyStateStore } from "./model.js";
import { noticesOf, type PassFacts } from "./notices.js";
import { toSend } from "./outbox.js";
import type { SendResult } from "./send.js";

export interface NotifyDeps {
  /** May throw (an unreadable settings.json). */
  config(): { config: NotifyConfig; problems: string[] };
  state: NotifyStateStore;
  send(channels: readonly Channel[], message: Message): Promise<SendResult[]>;
  now(): Date;
  warn(line: string): void;
}

const NOTHING = { sent: 0, results: [] as SendResult[] };

function sameState(a: NotifyState, b: NotifyState): boolean {
  return JSON.stringify(a.sent) === JSON.stringify(b.sent);
}

/**
 * Tell the channels what this pass has to say. Never throws; resolves when
 * done. The facts are gathered only once there is a channel, inside the guard.
 */
export async function notifyAfterPass(facts: () => PassFacts, deps: NotifyDeps): Promise<{ sent: number; results: SendResult[] }> {
  let config: NotifyConfig;
  try {
    config = deps.config().config;
  } catch (error) {
    deps.warn(`Notifications skipped: ${(error as Error).message}`);
    return NOTHING;
  }
  if (config.channels.length === 0) {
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
    const outbox = toSend(noticesOf(passFacts), config.events, before, deps.now(), ranOk, known);
    const message = messageOf(outbox.send);
    if (message === undefined) {
      if (!sameState(before, outbox.state)) {
        deps.state.save(outbox.state);
      }
      return NOTHING;
    }
    const results = await deps.send(config.channels, message);
    for (const result of results) {
      if (!result.ok) {
        deps.warn(`Could not notify ${result.name}: ${result.error ?? "failed"}`);
      }
    }
    const sent = results.filter((result) => result.ok && result.skipped !== true).length;
    if (sent > 0 && !sameState(before, outbox.state)) {
      deps.state.save(outbox.state);
    }
    return { sent, results };
  } catch (error) {
    deps.warn(`${gathered ? "Could not notify" : "Notifications skipped"}: ${(error as Error).message}`);
    return NOTHING;
  }
}
