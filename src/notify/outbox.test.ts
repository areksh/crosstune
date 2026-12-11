import { describe, expect, it } from "vitest";

import type { Notice } from "./notices.js";
import { afterFailure, REMIND_MS, RETRY_MS, toSend } from "./outbox.js";

const on = { changes: true, failures: true, signIn: true, conflicts: true, digest: false, outside: false };
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 27);
const at = (days: number) => new Date(T0 + days * DAY);
const none = new Set<string>();
const known = new Set(["j1", "l1"]);

function notice(overrides: Partial<Notice> = {}): Notice {
  return { key: "changes:j1:x", kind: "changes", event: "changes", text: "Fresh: +1 track", urgent: false, standing: false, ...overrides };
}

describe("toSend", () => {
  it("remembers a week as REMIND_MS", () => expect(REMIND_MS).toBe(7 * DAY));

  it("sends a change every time, and remembers nothing about it", () => {
    const change = notice();
    const first = toSend([change], on, { sent: {} }, at(0), none, known);
    expect(first.send).toEqual([change]);
    expect(first.state).toEqual({ sent: {} });
    expect(toSend([change], on, first.state, at(1), none, known).send).toEqual([change]);
  });

  it("sends a change made outside crosstune only when that event is on", () => {
    const outside = notice({ key: "outside:x", kind: "outside", event: "outside", text: "Mix changed outside crosstune." });
    expect(toSend([outside], on, { sent: {} }, at(0), none, known).send).toEqual([]);
    expect(toSend([outside], { ...on, outside: true }, { sent: {} }, at(0), none, known).send).toEqual([outside]);
  });

  it("sends a standing notice once, then not again within a week, then again", () => {
    const conflict = notice({ key: "conflict:l1", kind: "conflict", event: "conflicts", standing: true, urgent: true, subject: { id: "l1", name: "Mix" } });
    const first = toSend([conflict], on, { sent: {} }, at(0), none, known);
    expect(first.send).toEqual([conflict]);
    expect(first.state).toEqual({ sent: { "conflict:l1": { at: at(0).toISOString(), name: "Mix" } } });
    const second = toSend([conflict], on, first.state, at(6.9), none, known);
    expect(second.send).toEqual([]);
    expect(second.state).toEqual(first.state);
    const third = toSend([conflict], on, second.state, at(7), none, known);
    expect(third.send).toEqual([conflict]);
    expect(third.state.sent["conflict:l1"]).toEqual({ at: at(7).toISOString(), name: "Mix" });
  });

  it("does not change the state it is given", () => {
    const conflict = notice({ key: "conflict:l1", event: "conflicts", standing: true });
    const state = { sent: { "conflict:l1": { at: at(0).toISOString() }, "conflict:gone": { at: at(0).toISOString() } } };
    const copy = structuredClone(state);
    toSend([conflict], on, state, at(8), none, known);
    expect(state).toEqual(copy);
  });

  it("forgets a settled problem without a word", () => {
    const state = { sent: { "conflict:l1": { at: at(0).toISOString() } } };
    const out = toSend([], on, state, at(1), none, known);
    expect(out.send).toEqual([]);
    expect(out.state.sent).toEqual({});
  });

  it("keeps a failing job in mind while it has not run", () => {
    const state = { sent: { "failing:j1": { at: at(0).toISOString(), name: "Fresh" } } };
    const out = toSend([], on, state, at(1), none, known);
    expect(out.send).toEqual([]);
    expect(out.state).toEqual(state);
  });

  it("says once that a job is working again", () => {
    const state = { sent: { "failing:j1": { at: at(0).toISOString(), name: "Fresh" } } };
    const out = toSend([], on, state, at(1), new Set(["j1"]), known);
    expect(out.send).toEqual([
      {
        key: `recovered:j1:${at(1).toISOString()}`,
        kind: "recovered",
        event: "failures",
        text: "Fresh is working again.",
        urgent: false,
        standing: false,
        subject: { id: "j1", name: "Fresh" },
      },
    ]);
    expect(out.state.sent).toEqual({});
  });

  it("forgets a failing job that was deleted", () => {
    const state = { sent: { "failing:j1": { at: at(0).toISOString(), name: "Fresh" } } };
    const out = toSend([], on, state, at(1), none, new Set());
    expect(out.send).toEqual([]);
    expect(out.state.sent).toEqual({});
  });

  it("drops what its event switch turns off, standing or not", () => {
    const conflict = notice({ key: "conflict:l1", event: "conflicts", standing: true });
    const change = notice();
    const out = toSend([conflict, change], { ...on, conflicts: false, changes: false }, { sent: {} }, at(0), none, known);
    expect(out.send).toEqual([]);
    expect(out.state.sent).toEqual({});
    const state = { sent: { "failing:j1": { at: at(0).toISOString(), name: "Fresh" } } };
    const quiet = toSend([], { ...on, failures: false }, state, at(1), new Set(["j1"]), known);
    expect(quiet.send).toEqual([]);
    expect(quiet.state.sent).toEqual({});
  });

  it("counts a time that cannot be read as due, and replaces it", () => {
    const conflict = notice({ key: "conflict:l1", event: "conflicts", standing: true });
    const out = toSend([conflict], on, { sent: { "conflict:l1": { at: "not a time" } } }, at(1), none, known);
    expect(out.send).toEqual([conflict]);
    expect(out.state.sent["conflict:l1"]).toEqual({ at: at(1).toISOString() });
  });

  it("counts a time in the future as due, and replaces it", () => {
    const conflict = notice({ key: "conflict:l1", event: "conflicts", standing: true });
    const out = toSend([conflict], on, { sent: { "conflict:l1": { at: at(30).toISOString() } } }, at(1), none, known);
    expect(out.send).toEqual([conflict]);
    expect(out.state.sent["conflict:l1"]).toEqual({ at: at(1).toISOString() });
  });

  it("forgets a paused job once it is no longer paused, without a word", () => {
    const state = { sent: { "paused:j1": { at: at(0).toISOString(), name: "Fresh" } } };
    const out = toSend([], on, state, at(1), new Set(["j1"]), known);
    expect(out.send).toEqual([]);
    expect(out.state.sent).toEqual({});
  });
});

describe("toSend, stale similar artists", () => {
  const similar = notice({ key: "similar:j1", kind: "similar", event: "failures", standing: true, subject: { id: "j1", name: "Discover" } });

  it("sends it once, holds it back on the next pass, and forgets it after a successful refresh", () => {
    const first = toSend([similar], on, { sent: {} }, at(0), none, known);
    expect(first.send).toEqual([similar]);
    const second = toSend([similar], on, first.state, at(1), none, known);
    expect(second.send).toEqual([]);
    expect(second.state.sent["similar:j1"]).toBeDefined();
    const cleared = toSend([], on, second.state, at(2), none, known);
    expect(cleared.send).toEqual([]);
    expect(cleared.state.sent).toEqual({});
  });
});

describe("afterFailure", () => {
  const conflict = notice({ key: "conflict:l1", kind: "conflict", event: "conflicts", standing: true, urgent: true, subject: { id: "l1", name: "Mix" } });

  it("retries after an hour", () => expect(RETRY_MS).toBe(60 * 60 * 1000));

  it("makes each standing notice that was tried due again in an hour", () => {
    const before = { sent: {} };
    const outbox = toSend([conflict, notice()], on, before, at(0), none, known);
    const state = afterFailure(before, outbox, at(0));
    expect(state).toEqual({ sent: { "conflict:l1": { at: new Date(at(0).getTime() - REMIND_MS + RETRY_MS).toISOString(), name: "Mix" } } });
    expect(toSend([conflict], on, state, new Date(at(0).getTime() + RETRY_MS - 1), none, known).send).toEqual([]);
    expect(toSend([conflict], on, state, new Date(at(0).getTime() + RETRY_MS), none, known).send).toEqual([conflict]);
  });

  it("keeps what was not tried as toSend left it", () => {
    const before = { sent: { "conflict:l1": { at: at(0).toISOString(), name: "Mix" }, "failing:j1": { at: at(0).toISOString(), name: "Fresh" } } };
    const outbox = toSend([conflict], on, before, at(1), none, known);
    expect(outbox.send).toEqual([]);
    expect(afterFailure(before, outbox, at(1))).toEqual(outbox.state);
  });

  it("keeps the failing job of a recovery that was not told, so it is told later", () => {
    const before = { sent: { "failing:j1": { at: at(0).toISOString(), name: "Fresh" } } };
    const outbox = toSend([], on, before, at(1), new Set(["j1"]), known);
    expect(outbox.send.map((n) => n.kind)).toEqual(["recovered"]);
    expect(outbox.state.sent).toEqual({});
    expect(afterFailure(before, outbox, at(1))).toEqual(before);
  });

  it("does not change what it is given", () => {
    const before = { sent: { "failing:j1": { at: at(0).toISOString(), name: "Fresh" } } };
    const outbox = toSend([conflict], on, before, at(1), new Set(["j1"]), known);
    const copies = structuredClone({ before, outbox });
    afterFailure(before, outbox, at(1));
    expect({ before, outbox }).toEqual(copies);
  });
});

describe("toSend with its own reminder time", () => {
  it("tells a standing notice again after 3 days when set so, and not before", () => {
    const conflict = notice({ key: "conflict:l1", kind: "conflict", event: "conflicts", standing: true, urgent: true, subject: { id: "l1", name: "Mix" } });
    const first = toSend([conflict], on, { sent: {} }, at(0), none, known, 3 * DAY);
    expect(toSend([conflict], on, first.state, at(2.9), none, known, 3 * DAY).send).toEqual([]);
    expect(toSend([conflict], on, first.state, at(3), none, known, 3 * DAY).send).toEqual([conflict]);
    expect(toSend([conflict], on, first.state, at(3), none, known).send).toEqual([]);
  });
  it("schedules the retry against the same reminder time", () => {
    const conflict = notice({ key: "conflict:l1", kind: "conflict", event: "conflicts", standing: true, urgent: true, subject: { id: "l1", name: "Mix" } });
    const sent = toSend([conflict], on, { sent: {} }, at(0), none, known, 3 * DAY);
    const after = afterFailure({ sent: {} }, sent, at(0), 3 * DAY);
    expect(toSend([conflict], on, after, new Date(at(0).getTime() + RETRY_MS), none, known, 3 * DAY).send).toEqual([conflict]);
    expect(toSend([conflict], on, after, new Date(at(0).getTime() + RETRY_MS - 1), none, known, 3 * DAY).send).toEqual([]);
  });
});
