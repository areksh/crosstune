/**
 * The mark a scheduled pass leaves, so `crosstune doctor` can tell passes are
 * running. Nothing is read or written when nothing is scheduled (an idle setup
 * stays idle) or after a `busy` pass; otherwise one read and, at most every 5
 * minutes, one write. Nothing here can fail a pass.
 */

/** A heartbeat younger than this is not written again (an idle `serve` passes every minute). */
export const HEARTBEAT_EVERY_MS = 5 * 60 * 1000;
const FUTURE_LIMIT_MS = 24 * 60 * 60 * 1000;

export interface HeartbeatStore {
  read(): string | undefined;
  write(at: string): void;
}

export interface PassFacts {
  status: string;
  /** A managed playlist or a linked playlist is enabled, or a scheduled backup is set. */
  scheduled: boolean;
}

/** What the caller keeps for the life of the process. */
export interface HeartbeatMemo {
  warned?: boolean;
}

/** True when none was left, it is unreadable, or it is 5 minutes old; false when a day ahead or less (a clock set back a little). */
export function heartbeatDue(now: Date, lastPassAt: string | undefined): boolean {
  const last = lastPassAt === undefined ? Number.NaN : Date.parse(lastPassAt);
  if (!Number.isFinite(last)) {
    return true;
  }
  const age = now.getTime() - last;
  return age >= HEARTBEAT_EVERY_MS || age <= -FUTURE_LIMIT_MS;
}

const processMemo: HeartbeatMemo = {};

/** Leave the heartbeat after a pass that was not `busy`, when something is scheduled. Never throws; warns of a failure once per memo. */
export function leaveHeartbeat(
  store: HeartbeatStore,
  now: Date,
  facts: PassFacts,
  warn: (line: string) => void,
  memo: HeartbeatMemo = processMemo,
): void {
  if (facts.status === "busy" || !facts.scheduled) {
    return;
  }
  try {
    if (heartbeatDue(now, store.read())) {
      store.write(now.toISOString());
    }
  } catch (error) {
    if (memo.warned === true) {
      return;
    }
    memo.warned = true;
    try {
      warn(`Could not leave the pass's heartbeat (${error instanceof Error ? error.message : String(error)}); crosstune doctor may say no pass has run.`);
    } catch {
      // Nothing may escape.
    }
  }
}
