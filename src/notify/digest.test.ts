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
  it("stays at 08:00 local across a daylight-saving change", () => {
    // Europe/London ended summer time on 25 October 2026; in other zones this is an ordinary week.
    const slot = digestSlot(local(10, 28, 12, 0));
    expect([slot.getDay(), slot.getHours(), slot.getMinutes()]).toEqual([1, 8, 0]);
    expect(slot).toEqual(local(10, 26, 8, 0));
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

describe("digestMessage", () => {
  const now = new Date("2026-11-30T08:05:00.000Z");
  it("is undefined when no pass ran", () => {
    expect(digestMessage(digestOf([], { now }), ["x"])).toBeUndefined();
  });
  it("names the period it covers in the title", () => {
    expect(digestMessage(digestOf(records(1), { now: new Date("2026-11-28T20:00:00.000Z"), days: 1 }), [])?.title).toBe("crosstune: the last day");
    expect(digestMessage(digestOf(records(1), { now, days: 30 }), [])?.title).toBe("crosstune: the last 30 days");
  });
  it("has the title, rows, totals and attention", () => {
    const message = digestMessage(digestOf(records(2), { now }), ["Mix has been failing"]);
    expect(message?.title).toBe("crosstune: the last 7 days");
    expect(message?.urgent).toBe(false);
    expect(message?.body.split("\n")).toEqual([
      "Playlist 0: 1 pass, +1 song",
      "Playlist 1: 1 pass, +1 song",
      "In all: 2 playlists, 2 passes, +2 songs.",
      "Needs attention:",
      "- Mix has been failing",
    ]);
  });
  it("lists at most 15 rows and 5 attention lines", () => {
    const digest = digestOf(records(18), { now });
    expect(digest.rows).toHaveLength(18);
    const message = digestMessage(digest, Array.from({ length: 8 }, (_, n) => `problem ${n}`));
    const lines = message?.body.split("\n") ?? [];
    expect(lines.filter((line) => line.startsWith("Playlist "))).toHaveLength(15);
    expect(lines).toContain("and 3 more");
    expect(lines.filter((line) => line.startsWith("- "))).toHaveLength(5);
    expect(lines[lines.length - 1]).toBe("and 3 more");
  });
  it("shows the quiet line and carries no error text", () => {
    const digest = digestOf([...records(1, { error: "secret token abc" }), ...records(2).map((r) => ({ ...r, jobId: `q${r.jobId}`, result: { ...r.result, added: 0 } }))], { now });
    const message = digestMessage(digest, []);
    expect(message?.body).toContain("2 more ran with nothing to report.");
    expect(message?.body).not.toContain("secret");
  });
});
