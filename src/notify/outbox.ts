/**
 * Which notices go out now, given what was already said. Pure: the state in,
 * the notices to send and the state to keep out (nothing is mutated).
 */

import type { EventName, NotifyState } from "./model.js";
import type { Notice } from "./notices.js";

/** A standing notice that lasts is told again after this long. */
export const REMIND_MS = 7 * 24 * 60 * 60 * 1000;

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
    const due = before === undefined || now.getTime() - Date.parse(before.at) >= REMIND_MS;
    const name = notice.subject?.name ?? before?.name;
    if (due) {
      send.push(notice);
    }
    sent[notice.key] = {
      at: due ? now.toISOString() : (before?.at ?? now.toISOString()),
      ...(name !== undefined && { name }),
    };
  }

  // What was said before and is not being said now.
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
