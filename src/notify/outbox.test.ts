import { describe, expect, it } from "vitest";

import type { Notice } from "./notices.js";
import { REMIND_MS, toSend } from "./outbox.js";

const on = { changes: true, failures: true, signIn: true, conflicts: true };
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
});
