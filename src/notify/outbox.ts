/**
 * Which notices go out now, given what was already said. Pure: the state in,
 * the notices to send and the state to keep out (nothing is mutated).
 */

import type { EventName, NotifyState } from "./model.js";
import type { Notice } from "./notices.js";

/** A standing notice that lasts is told again after this long. */
export const REMIND_MS = 7 * 24 * 60 * 60 * 1000;

/** A standing notice that no channel took is tried again after this long. */
export const RETRY_MS = 60 * 60 * 1000;

export interface Outbox {
  send: Notice[];
  state: NotifyState;
}

const FAILING = "failing:";

/**
 * @param ranOk ids of jobs and links that ran without failing this pass
 * @param known ids of every job and link that exists
 */
export function toSend(
  notices: readonly Notice[],
  events: Record<EventName, boolean>,
  state: NotifyState,
  now: Date,
  ranOk: ReadonlySet<string>,
  known: ReadonlySet<string>,
  remindMs: number = REMIND_MS,
): Outbox {
  const send: Notice[] = [];
  const sent: NotifyState["sent"] = {};
  const current = new Set<string>();

  for (const notice of notices) {
    if (!events[notice.event]) {
      continue;
    }
    if (!notice.standing) {
      send.push(notice);
      continue;
    }
    current.add(notice.key);
    const before = state.sent[notice.key];
    // A time that cannot be read, or one in the future, counts as due and is replaced.
    const age = before === undefined ? NaN : now.getTime() - Date.parse(before.at);
    const due = !(age >= 0 && age < remindMs);
    const name = notice.subject?.name ?? before?.name;
    if (due) {
      send.push(notice);
    }
    sent[notice.key] = {
      at: due ? now.toISOString() : (before?.at ?? now.toISOString()),
      ...(name !== undefined && { name }),
    };
  }

  // What was said before and is not being said now. Only a failing job or link
  // is carried over (or told as working again); anything else that stopped,
  // such as a paused job that was resumed or removed, is dropped.
  for (const [key, entry] of Object.entries(state.sent)) {
    if (current.has(key) || !key.startsWith(FAILING)) {
      continue; // Settled (or still current): nothing to carry over.
    }
    const id = key.slice(FAILING.length);
    if (ranOk.has(id)) {
      if (events.failures) {
        send.push({
          key: `recovered:${id}:${now.toISOString()}`,
          kind: "recovered",
          event: "failures",
          text: `${entry.name ?? id} is working again.`,
          urgent: false,
          standing: false,
          subject: { id, name: entry.name ?? id },
        });
      }
    } else if (known.has(id)) {
      sent[key] = { ...entry };
    }
  }

  return { send, state: { sent } };
}

/**
 * The state to keep when `outbox`'s message reached no channel: each standing
 * notice it tried is due again in {@link RETRY_MS} (not at every pass), and the
 * failing job or link of a "working again" it tried is kept as it was, so that
 * is told later rather than lost. Its "changes" lines are not kept. Pure.
 */
export function afterFailure(before: NotifyState, outbox: Outbox, now: Date, remindMs: number = REMIND_MS): NotifyState {
  const sent: NotifyState["sent"] = { ...outbox.state.sent };
  const retry = new Date(now.getTime() - remindMs + RETRY_MS).toISOString();
  for (const notice of outbox.send) {
    if (notice.standing) {
      sent[notice.key] = { ...sent[notice.key], at: retry };
    } else if (notice.kind === "recovered" && notice.subject !== undefined) {
      const key = `${FAILING}${notice.subject.id}`;
      const was = before.sent[key];
      if (was !== undefined) {
        sent[key] = { ...was };
      }
    }
  }
  return { sent };
}
