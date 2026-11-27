import { describe, expect, it } from "vitest";

import type { Notice } from "../notify/notices.js";
import type { RunResultSummary } from "./model.js";
import { attentionOf, digestOf, formatDigest, localDay, rowLine, type Digest } from "./digest.js";
import type { RunRecord } from "./stores.js";

const NOW = new Date("2026-11-27T12:00:00.000Z");

function result(over: Partial<RunResultSummary> = {}): RunResultSummary {
  return { at: "2026-11-26T06:00:00.000Z", status: "ok", added: 0, removed: 0, dismissed: 0, notes: [], ...over };
}

function record(jobId: string, at: string, over: Partial<RunResultSummary> = {}, jobName = `Name ${jobId}`): RunRecord {
  return { at, jobId, jobName, result: result({ at, ...over }), durationMs: 10 };
}

describe("digestOf", () => {
  it("sums a playlist's passes by outcome and its songs added, removed and replaced", () => {
    const digest = digestOf(
      [
        record("a", "2026-11-26T06:00:00.000Z", { added: 5, removed: 1, replaced: 2, tidyRemoved: 3, dismissed: 4 }),
        record("a", "2026-11-25T06:00:00.000Z", { added: 7, removed: 2 }),
        record("a", "2026-11-24T06:00:00.000Z", { status: "failed", error: "boom" }),
        record("a", "2026-11-23T06:00:00.000Z", { status: "paused" }),
      ],
      { now: NOW },
    );
    expect(digest.rows).toHaveLength(1);
    expect(digest.rows[0]).toMatchObject({
      id: "a", kind: "managed", passes: 4, ok: 2, failed: 1, paused: 1, conflicts: 0,
      added: 12, removed: 3, replaced: 2, tidyRemoved: 3, dismissed: 4,
      last: { at: "2026-11-26T06:00:00.000Z", status: "ok" },
    });
    expect(digest.totals).toEqual({ playlists: 1, passes: 4, added: 12, removed: 6, replaced: 2, failed: 1, conflicts: 0 });
  });

  it("counts a partial pass as ok and a conflict as a conflict, not a failure", () => {
    const digest = digestOf(
      [
        record("a", "2026-11-26T06:00:00.000Z", { status: "partial", added: 1 }),
        record("l", "2026-11-26T07:00:00.000Z", { status: "conflict" }),
      ],
      { now: NOW, linked: new Set(["l"]) },
    );
    const a = digest.rows.find((row) => row.id === "a");
    const l = digest.rows.find((row) => row.id === "l");
    expect(a).toMatchObject({ ok: 1, failed: 0 });
    expect(l).toMatchObject({ ok: 0, failed: 0, conflicts: 1 });
    expect(digest.totals).toMatchObject({ failed: 0, conflicts: 1 });
  });

  it("takes the waiting suggestions from the latest pass only", () => {
    const digest = digestOf(
      [
        record("a", "2026-11-25T06:00:00.000Z", { suggested: 9 }),
        record("a", "2026-11-26T06:00:00.000Z", { suggested: 4 }),
        record("a", "2026-11-24T06:00:00.000Z", { suggested: 7 }),
      ],
      { now: NOW },
    );
    expect(digest.rows[0]?.waiting).toBe(4);
    const cleared = digestOf(
      [record("a", "2026-11-25T06:00:00.000Z", { suggested: 9 }), record("a", "2026-11-26T06:00:00.000Z", { added: 1 })],
      { now: NOW },
    );
    expect(cleared.rows[0]?.waiting).toBe(0);
  });

  it("shows one row per id under its latest name", () => {
    const digest = digestOf(
      [
        record("a", "2026-11-24T06:00:00.000Z", { added: 1 }, "Old name"),
        record("a", "2026-11-26T06:00:00.000Z", { added: 1 }, "New name"),
      ],
      { now: NOW },
    );
    expect(digest.rows.map((row) => row.name)).toEqual(["New name"]);
  });

  it("leaves records outside the period out, by their time", () => {
    const digest = digestOf(
      [
        record("a", "2026-11-26T06:00:00.000Z", { added: 1 }),
        record("a", "2026-11-19T11:59:59.000Z", { added: 100 }),
        record("b", "2026-11-10T06:00:00.000Z", { added: 5 }),
      ],
      { now: NOW },
    );
    expect(digest.from).toBe("2026-11-20T12:00:00.000Z");
    expect(digest.to).toBe("2026-11-27T12:00:00.000Z");
    expect(digest.rows.map((row) => [row.id, row.passes, row.added])).toEqual([["a", 1, 1]]);
    expect(digest.totals.playlists).toBe(1);
  });

  it("orders failed first, then in conflict, then by songs changed, then by name", () => {
    const digest = digestOf(
      [
        record("m1", "2026-11-26T06:00:00.000Z", { added: 2 }, "Zed"),
        record("m2", "2026-11-26T06:00:00.000Z", { added: 2 }, "Alpha"),
        record("m3", "2026-11-26T06:00:00.000Z", { added: 9 }, "Big"),
        record("c", "2026-11-26T06:00:00.000Z", { status: "conflict" }, "Linked"),
        record("f", "2026-11-26T06:00:00.000Z", { status: "failed" }, "Broken"),
        // failed earlier, fine now: not first
        record("r", "2026-11-25T06:00:00.000Z", { status: "failed" }, "Recovered"),
        record("r", "2026-11-26T06:00:00.000Z", { added: 1 }, "Recovered"),
      ],
      { now: NOW, linked: new Set(["c"]) },
    );
    expect(digest.rows.map((row) => row.name)).toEqual(["Broken", "Linked", "Big", "Alpha", "Zed", "Recovered"]);
  });

  it("ranks a playlist whose latest pass paused it with the failed ones", () => {
    const digest = digestOf(
      [
        record("m", "2026-11-26T06:00:00.000Z", { added: 9 }, "Big"),
        record("c", "2026-11-26T06:00:00.000Z", { status: "conflict" }, "Linked"),
        record("f", "2026-11-26T06:00:00.000Z", { status: "failed" }, "Broken"),
        record("p", "2026-11-26T06:00:00.000Z", { status: "paused" }, "Abandoned"),
        // paused earlier, fine now: not first
        record("r", "2026-11-25T06:00:00.000Z", { status: "paused" }, "Back"),
        record("r", "2026-11-26T06:00:00.000Z", { added: 1 }, "Back"),
      ],
      { now: NOW, linked: new Set(["c"]) },
    );
    expect(digest.rows.map((row) => row.name)).toEqual(["Abandoned", "Broken", "Linked", "Big", "Back"]);
  });

  it("counts playlists with nothing to report as quiet and does not list them", () => {
    const digest = digestOf(
      [
        record("q1", "2026-11-26T06:00:00.000Z"),
        record("q2", "2026-11-26T06:00:00.000Z", { dismissed: 3 }),
        record("w", "2026-11-26T06:00:00.000Z", { suggested: 2 }),
      ],
      { now: NOW },
    );
    expect(digest.rows.map((row) => row.id)).toEqual(["w"]);
    expect(digest.quiet).toBe(2);
    expect(digest.totals.playlists).toBe(3);
  });

  it("says since when it counts when the log was truncated", () => {
    const short = digestOf([record("a", "2026-11-25T06:00:00.000Z", { added: 1 })], { now: NOW });
    expect(short.since).toBe("2026-11-25T06:00:00.000Z");
    const full = digestOf([record("a", "2026-11-10T06:00:00.000Z"), record("a", "2026-11-25T06:00:00.000Z")], { now: NOW });
    expect(full.since).toBeUndefined();
    // The oldest record anywhere in the log counts, though it is outside the period.
    const none = digestOf([record("a", "2026-11-20T11:00:00.000Z")], { now: NOW });
    expect(none.since).toBeUndefined();
    expect(digestOf([], { now: NOW }).since).toBeUndefined();
  });

  it("skips records it cannot read", () => {
    const good = record("a", "2026-11-26T06:00:00.000Z", { added: 1 });
    const noResult = { at: "2026-11-26T06:00:00.000Z", jobId: "x", jobName: "X", durationMs: 1 } as unknown as RunRecord;
    const badDate = record("y", "not a date", { added: 4 });
    const digest = digestOf([noResult, badDate, good], { now: NOW });
    expect(digest.rows.map((row) => row.id)).toEqual(["a"]);
    expect(digest.totals.passes).toBe(1);
    expect(digest.since).toBe("2026-11-26T06:00:00.000Z");
  });

  it("marks linked playlists by the ids given", () => {
    const digest = digestOf(
      [record("l", "2026-11-26T06:00:00.000Z", { added: 1 }), record("m", "2026-11-26T06:00:00.000Z", { added: 1 })],
      { now: NOW, linked: new Set(["l"]) },
    );
    expect(digest.rows.map((row) => [row.id, row.kind]).sort()).toEqual([["l", "linked"], ["m", "managed"]]);
  });

  it("counts a record with no name under a fallback name, and skips one with no id", () => {
    const unnamed = (jobId: string, at: string, over: Partial<RunResultSummary> = {}): RunRecord =>
      ({ ...record(jobId, at, over), jobName: undefined }) as unknown as RunRecord;
    const noId = { ...record("x", "2026-11-26T06:00:00.000Z", { added: 50 }), jobId: undefined } as unknown as RunRecord;
    const digest = digestOf(
      [
        unnamed("bbbb", "2026-11-26T06:00:00.000Z", { added: 1 }),
        unnamed("aaaa", "2026-11-26T06:00:00.000Z", { added: 1 }),
        noId,
        record("c", "2026-11-24T06:00:00.000Z", { added: 1 }, "Earlier name"),
        unnamed("c", "2026-11-26T06:00:00.000Z", { added: 1 }),
      ],
      { now: NOW },
    );
    expect(digest.rows.map((row) => row.name)).toEqual(["Earlier name", "Playlist aaaa", "Playlist bbbb"]);
    expect(digest.totals.passes).toBe(4);
    expect(digest.totals.added).toBe(4);
  });

  it("takes a days that is not a finite number as the default, and clamps infinity", () => {
    expect(digestOf([], { now: NOW, days: NaN }).days).toBe(7);
    expect(digestOf([], { now: NOW, days: Infinity }).days).toBe(90);
    expect(digestOf([], { now: NOW, days: -Infinity }).days).toBe(1);
  });

  it("clamps days to 1..90", () => {
    expect(digestOf([], { now: NOW }).days).toBe(7);
    expect(digestOf([], { now: NOW, days: 0 }).days).toBe(1);
    expect(digestOf([], { now: NOW, days: 500 }).days).toBe(90);
    expect(digestOf([], { now: NOW, days: 30 }).days).toBe(30);
    expect(digestOf([], { now: NOW, days: 1 }).from).toBe("2026-11-26T12:00:00.000Z");
  });
});

describe("rowLine", () => {
  const base = { passes: 0, ok: 0, failed: 0, paused: 0, conflicts: 0, added: 0, removed: 0, replaced: 0, tidyRemoved: 0, dismissed: 0, waiting: 0 };
  const row = (over: Partial<Parameters<typeof rowLine>[0]>): Parameters<typeof rowLine>[0] => ({
    id: "a", name: "A", kind: "managed", ...base, last: { at: "2026-11-26T06:00:00.000Z", status: "ok" }, ...over,
  });

  it("writes the parts, leaving out the zero ones", () => {
    expect(rowLine(row({ passes: 28, added: 12, removed: 3, replaced: 2, failed: 1, waiting: 4 }))).toBe(
      "28 passes, +12 -3 songs, 2 replaced; 1 failed; 4 suggestions waiting",
    );
  });

  it("uses singular forms and folds tidied-away songs into the minus", () => {
    expect(rowLine(row({ passes: 1, added: 1 }))).toBe("1 pass, +1 song");
    expect(rowLine(row({ passes: 2, removed: 1 }))).toBe("2 passes, -1 song");
    expect(rowLine(row({ passes: 2, added: 1, removed: 1 }))).toBe("2 passes, +1 -1 songs");
    expect(rowLine(row({ passes: 2, removed: 1, tidyRemoved: 2 }))).toBe("2 passes, -3 songs");
    expect(rowLine(row({ passes: 1, waiting: 1 }))).toBe("1 pass; 1 suggestion waiting");
  });

  it("says kept out", () => {
    expect(rowLine(row({ passes: 3, added: 2, dismissed: 3 }))).toBe("3 passes, +2 songs, 3 kept out");
  });

  it("says a failure is still failing only when the latest pass failed", () => {
    expect(rowLine(row({ passes: 3, failed: 1, last: { at: "x", status: "failed" } }))).toBe("3 passes; 1 failed (still failing)");
    expect(rowLine(row({ passes: 3, failed: 2, last: { at: "x", status: "ok" } }))).toBe("3 passes; 2 failed");
  });

  it("says paused, with no count, only when the latest pass paused it", () => {
    expect(rowLine(row({ passes: 2, paused: 2, last: { at: "x", status: "paused" } }))).toBe("2 passes; paused");
    expect(rowLine(row({ passes: 3, failed: 1, paused: 1, last: { at: "x", status: "paused" } }))).toBe("3 passes; 1 failed; paused");
    expect(rowLine(row({ passes: 3, added: 1, paused: 1, last: { at: "x", status: "ok" } }))).toBe("3 passes, +1 song");
  });

  it("says in conflict when the latest pass is one, and was in conflict when an earlier pass was", () => {
    expect(rowLine(row({ passes: 2, conflicts: 1, kind: "linked", last: { at: "x", status: "conflict" } }))).toBe("2 passes; in conflict");
    expect(rowLine(row({ passes: 3, added: 2, conflicts: 2, kind: "linked", last: { at: "x", status: "ok" } }))).toBe(
      "3 passes, +2 songs; was in conflict",
    );
  });
});

describe("formatDigest", () => {
  const digest: Digest = {
    from: "2026-11-20T12:00:00.000Z",
    to: "2026-11-27T12:00:00.000Z",
    days: 7,
    rows: [
      { id: "a", name: "Mix", kind: "managed", passes: 7, ok: 6, failed: 1, paused: 0, conflicts: 0, added: 12, removed: 3, replaced: 2, tidyRemoved: 0, dismissed: 0, waiting: 4, last: { at: "2026-11-26T06:00:00.000Z", status: "failed" } },
      { id: "l", name: "Both", kind: "linked", passes: 7, ok: 6, failed: 0, paused: 0, conflicts: 1, added: 0, removed: 0, replaced: 0, tidyRemoved: 0, dismissed: 0, waiting: 0, last: { at: "2026-11-26T06:00:00.000Z", status: "conflict" } },
    ],
    quiet: 3,
    totals: { playlists: 5, passes: 35, added: 12, removed: 3, replaced: 2, failed: 1, conflicts: 1 },
  };

  it("formats rows, the quiet line, the totals and what needs attention; and the empty case", () => {
    expect(formatDigest(digest, ["Mix has failed 3 times in a row; see crosstune for why."])).toBe(
      [
        "The last 7 days",
        "",
        "Mix: 7 passes, +12 -3 songs, 2 replaced; 1 failed (still failing); 4 suggestions waiting",
        "Both: 7 passes; in conflict",
        "",
        "3 more ran with nothing to report.",
        "",
        "In all: 5 playlists, 35 passes, +12 -3 songs, 2 replaced, 1 failed, 1 in conflict.",
        "",
        "Needs attention:",
        "- Mix has failed 3 times in a row; see crosstune for why.",
      ].join("\n"),
    );
    // Late in the evening, local time: in a zone west of Greenwich the UTC date is the next day.
    expect(formatDigest({ ...digest, days: 30, since: new Date(2026, 10, 25, 23, 30).toISOString() })).toContain(
      "The last 30 days (the log goes back to 2026-11-25)",
    );
    const empty = { ...digest, rows: [], quiet: 0, totals: { playlists: 0, passes: 0, added: 0, removed: 0, replaced: 0, failed: 0, conflicts: 0 } };
    expect(formatDigest(empty)).toBe("No scheduled pass ran in the last 7 days.");
    expect(formatDigest(empty, ["Qobuz needs you to sign in again."])).toBe(
      "No scheduled pass ran in the last 7 days.\n\nNeeds attention:\n- Qobuz needs you to sign in again.",
    );
  });
});

describe("localDay", () => {
  it("is the day in this computer's zone, whatever the zone", () => {
    expect(localDay(new Date(2026, 10, 25, 23, 30).toISOString())).toBe("2026-11-25");
    expect(localDay(new Date(2026, 10, 25, 0, 30).toISOString())).toBe("2026-11-25");
    expect(localDay(new Date(2026, 0, 5, 12, 0).toISOString())).toBe("2026-01-05");
  });
});

describe("formatDigest with records outside the period", () => {
  it("prints only that no pass ran, with no remark about the log", () => {
    const digest = digestOf([record("a", "2026-09-01T06:00:00.000Z", { added: 3 })], { now: NOW });
    expect(digest.totals.passes).toBe(0);
    expect(formatDigest(digest)).toBe("No scheduled pass ran in the last 7 days.");
  });
});

describe("attentionOf", () => {
  const notice = (over: Partial<Notice>): Notice => ({ key: "k", kind: "changes", event: "changes", text: "t", urgent: false, standing: false, ...over });

  it("keeps the standing notices' texts, in order", () => {
    expect(
      attentionOf([
        notice({ text: "changed", standing: false }),
        notice({ text: "failing", kind: "failing", standing: true }),
        notice({ text: "waiting", kind: "suggestions", standing: true }),
      ]),
    ).toEqual(["failing", "waiting"]);
  });
});
