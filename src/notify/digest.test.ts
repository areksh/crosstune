import { describe, expect, it } from "vitest";

import { digestOf } from "../jobs/digest.js";
import type { RunRecord } from "../jobs/stores.js";
import { digestDue, digestMessage, digestSlot } from "./digest.js";

// Local-time constructors, so the tests hold in any zone. Monday is 30 November 2026.
const local = (month: number, day: number, hour = 0, minute = 0) => new Date(2026, month - 1, day, hour, minute);

describe("digestSlot", () => {
  it("is the Monday before on a Wednesday", () => {
    expect(digestSlot(local(11, 25, 14, 0))).toEqual(local(11, 23, 8, 0));
  });
  it("is the Monday before at 07:59 on a Monday", () => {
    expect(digestSlot(local(11, 30, 7, 59))).toEqual(local(11, 23, 8, 0));
  });
  it("is that Monday at 08:00 on a Monday", () => {
    expect(digestSlot(local(11, 30, 8, 0))).toEqual(local(11, 30, 8, 0));
  });
  it("is the Monday before on a Sunday", () => {
    expect(digestSlot(local(11, 29, 23, 59))).toEqual(local(11, 23, 8, 0));
  });
  it("is a Monday at 08:00 local, not after now and less than a week and an hour before it, every hour across the 2026 daylight-saving weekends", () => {
    // Europe changes on 29 March and 25 October, North America on 8 March and 1 November;
    // hour by hour from the Thursday before to the Wednesday after each, so whatever the zone, its change is crossed.
    const HOUR = 60 * 60 * 1000;
    const weekends = [Date.UTC(2026, 2, 5), Date.UTC(2026, 2, 26), Date.UTC(2026, 9, 22), Date.UTC(2026, 9, 29)];
    let checked = 0;
    for (const start of weekends) {
      for (let at = start; at < start + 7 * 24 * HOUR; at += HOUR) {
        const now = new Date(at);
        const slot = digestSlot(now);
        expect([slot.getDay(), slot.getHours(), slot.getMinutes(), slot.getSeconds()], now.toISOString()).toEqual([1, 8, 0, 0]);
        expect(slot.getTime(), now.toISOString()).toBeLessThanOrEqual(now.getTime());
        expect(now.getTime() - slot.getTime(), now.toISOString()).toBeLessThan(7 * 24 * HOUR + HOUR);
        checked += 1;
      }
    }
    expect(checked).toBe(4 * 7 * 24);
  });
});

describe("digestDue", () => {
  const now = local(11, 30, 8, 5);
  it("notes when nothing is recorded", () => {
    expect(digestDue(now, {})).toBe("note");
  });
  it("notes when the record cannot be read", () => {
    expect(digestDue(now, { digestAt: "garbage" })).toBe("note");
  });
  it("waits when recorded this week", () => {
    expect(digestDue(now, { digestAt: local(11, 30, 8, 0).toISOString() })).toBe("wait");
    expect(digestDue(now, { digestAt: local(11, 30, 8, 3).toISOString() })).toBe("wait");
  });
  it("sends when recorded last week", () => {
    expect(digestDue(now, { digestAt: local(11, 23, 8, 0).toISOString() })).toBe("send");
  });
  it("sends once for three weeks ago, then waits when the slot is stamped", () => {
    const stamp = local(11, 9, 8, 0).toISOString();
    expect(digestDue(now, { digestAt: stamp })).toBe("send");
    expect(digestDue(now, { digestAt: digestSlot(now).toISOString() })).toBe("wait");
  });
  it("waits when the clock was set back", () => {
    expect(digestDue(local(11, 20, 9, 0), { digestAt: local(11, 30, 8, 0).toISOString() })).toBe("wait");
  });
});

function records(count: number, over: { error?: string } = {}): RunRecord[] {
  const at = "2026-11-28T06:00:00.000Z";
  return Array.from({ length: count }, (_, n) => ({
    at, jobId: `p${n}`, jobName: `Playlist ${n}`, durationMs: 1,
    result: { at, status: over.error === undefined ? "ok" : "failed", added: 1, removed: 0, dismissed: 0, notes: [], ...(over.error !== undefined && { error: over.error }) },
  })) as RunRecord[];
}

/** A record from long before, so the log reaches back over the whole period and no `since` is said. */
const reachingBack = (list: RunRecord[]): RunRecord[] => [
  { ...records(1)[0]!, at: "2026-09-01T06:00:00.000Z", jobId: "old", result: { ...records(1)[0]!.result, at: "2026-09-01T06:00:00.000Z" } },
  ...list,
];

describe("digestMessage", () => {
  const now = new Date("2026-11-30T08:05:00.000Z");
  it("is undefined only when no pass ran and nothing needs attention", () => {
    expect(digestMessage(digestOf([], { now }), [])).toBeUndefined();
  });
  it("says no pass ran, then what needs attention, when no pass ran but something needs attention", () => {
    const message = digestMessage(digestOf([], { now }), ["Qobuz needs you to sign in again."]);
    expect(message).toEqual({
      title: "crosstune: the last 7 days",
      body: ["No scheduled pass ran in the last 7 days.", "Needs attention:", "- Qobuz needs you to sign in again."].join("\n"),
      urgent: false,
    });
    const many = digestMessage(digestOf([], { now, days: 1 }), Array.from({ length: 7 }, (_, n) => `problem ${n}`));
    expect(many?.body.split("\n")).toEqual([
      "No scheduled pass ran in the last day.",
      "Needs attention:",
      ...Array.from({ length: 5 }, (_, n) => `- problem ${n}`),
      "and 2 more",
    ]);
  });
  it("says since when, as the local day, when the log is shorter than the period", () => {
    // Late in the evening, local time: west of Greenwich the UTC date is the next day.
    const at = new Date(2026, 10, 27, 23, 30).toISOString();
    const short = digestOf([{ ...records(1)[0]!, at, result: { ...records(1)[0]!.result, at } }], { now: new Date(2026, 10, 30, 8, 5) });
    expect(short.since).toBe(at);
    expect(digestMessage(short, [])?.title).toBe("crosstune: since 2026-11-27");
  });
  it("names the period it covers in the title", () => {
    expect(digestMessage(digestOf(reachingBack(records(1)), { now: new Date("2026-11-28T20:00:00.000Z"), days: 1 }), [])?.title).toBe("crosstune: the last day");
    expect(digestMessage(digestOf(reachingBack(records(1)), { now, days: 30 }), [])?.title).toBe("crosstune: the last 30 days");
  });
  it("has the title, then what needs attention, then the rows and totals", () => {
    const message = digestMessage(digestOf(reachingBack(records(2)), { now }), ["Mix has been failing"]);
    expect(message?.title).toBe("crosstune: the last 7 days");
    expect(message?.urgent).toBe(false);
    expect(message?.body.split("\n")).toEqual([
      "Needs attention:",
      "- Mix has been failing",
      "Playlist 0: 1 pass, +1 song",
      "Playlist 1: 1 pass, +1 song",
      "In all: 2 playlists, 2 passes, +2 songs.",
    ]);
  });
  it("lists at most 5 attention lines first, then at most 15 rows, the quiet line and the totals", () => {
    const quiet = records(2).map((r) => ({ ...r, jobId: `q${r.jobId}`, result: { ...r.result, added: 0 } }));
    const digest = digestOf([...records(18), ...quiet], { now });
    expect(digest.rows).toHaveLength(18);
    const message = digestMessage(digest, Array.from({ length: 8 }, (_, n) => `problem ${n}`));
    const lines = message?.body.split("\n") ?? [];
    expect(lines.slice(0, 7)).toEqual(["Needs attention:", ...Array.from({ length: 5 }, (_, n) => `- problem ${n}`), "and 3 more"]);
    expect(lines.slice(7, 22).every((line) => line.startsWith("Playlist "))).toBe(true);
    expect(lines.slice(22)).toEqual(["and 3 more", "2 more ran with nothing to report.", "In all: 20 playlists, 20 passes, +18 songs."]);
  });
  it("shows the quiet line and carries no error text", () => {
    const digest = digestOf([...records(1, { error: "secret token abc" }), ...records(2).map((r) => ({ ...r, jobId: `q${r.jobId}`, result: { ...r.result, added: 0 } }))], { now });
    const message = digestMessage(digest, []);
    expect(message?.body).toContain("2 more ran with nothing to report.");
    expect(message?.body).not.toContain("secret");
  });
});

describe("digestSlot with its own weekday and hour", () => {
  it("is Wednesday 18:00 when set so", () => {
    const slot = { weekday: 3, hour: 18 };
    expect(digestSlot(local(11, 25, 19, 0), slot)).toEqual(local(11, 25, 18, 0));
    expect(digestSlot(local(11, 25, 17, 59), slot)).toEqual(local(11, 18, 18, 0));
    expect(digestDue(local(11, 25, 19, 0), { digestAt: local(11, 18, 18, 0).toISOString() }, slot)).toBe("send");
    expect(digestDue(local(11, 25, 17, 0), { digestAt: local(11, 18, 18, 0).toISOString() }, slot)).toBe("wait");
  });
  it("is Monday 08:00 without it", () => {
    expect(digestSlot(local(11, 25, 19, 0))).toEqual(local(11, 23, 8, 0));
  });
});
