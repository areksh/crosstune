import { describe, expect, it } from "vitest";

import { qid } from "../services/ids.test-support.js";
import {
  describeChanges,
  describeResult,
  describeSchedule,
  describeSource,
  describeWindow,
  formatJobList,
  formatPreview,
  formatRunSummary,
} from "./format.js";
import { emptyJobState, validateJob } from "./model.js";

const job = validateJob({
  id: "a1b2c3d4",
  name: "Fresh",
  createdAt: "2026-11-01T00:00:00.000Z",
  kind: "playlist",
  schedule: { every: "week", weekday: 5, at: "07:30" },
  target: { type: "created" },
  tidy: { dedupe: {}, upgrade: { mode: "suggest" } },
  source: {
    type: "new-releases",
    artists: { type: "list", artists: [{ id: qid(1), name: "Air" }, { id: qid(2), name: "Bonobo" }] },
    similar: { perArtist: 3, refreshDays: 30 },
    window: { type: "last-days", days: 30 },
  },
});

describe("describe*", () => {
  it("words schedules", () => {
    expect(describeSchedule({ every: "hour" })).toBe("Every hour");
    expect(describeSchedule({ every: "day", at: "06:00" })).toBe("Daily at 06:00");
    expect(describeSchedule({ every: "week", weekday: 5, at: "07:30" })).toBe("Fridays at 07:30");
  });

  it("words windows", () => {
    expect(describeWindow({ type: "last-days", days: 1 })).toBe("released in the last day");
    expect(describeWindow({ type: "last-days", days: 30 })).toBe("released in the last 30 days");
    expect(describeWindow({ type: "since", date: "2026-01-01" })).toBe("released since 2026-01-01");
    expect(describeWindow({ type: "latest-per-artist", count: 1 })).toBe("each artist's newest release");
    expect(describeWindow({ type: "latest-per-artist", count: 3 })).toBe("each artist's 3 newest releases");
  });

  it("words results", () => {
    expect(describeResult({ at: "", status: "ok", added: 2, removed: 1, dismissed: 0, notes: [] })).toBe(
      "ok: +2 tracks, -1 track",
    );
    expect(describeResult({ at: "", status: "ok", added: 0, removed: 0, dismissed: 0, notes: [] })).toBe(
      "ok: no changes",
    );
    expect(describeResult({ at: "", status: "ok", added: 0, removed: 0, dismissed: 0, replaced: 2, suggested: 1, notes: [] })).toBe(
      "ok: 2 replaced, 1 suggestion",
    );
    expect(
      describeResult({ at: "", status: "failed", added: 0, removed: 0, dismissed: 0, notes: [], error: "HTTP 500" }),
    ).toBe("failed: HTTP 500");
    expect(describeResult({ at: "", status: "partial", added: 1, removed: 0, dismissed: 2, notes: [] })).toBe(
      "partial: +1 track, 2 dismissed",
    );
  });
});

describe("describeChanges", () => {
  it("lists what changed, or says nothing did", () => {
    expect(describeChanges({ at: "", status: "ok", added: 2, removed: 1, dismissed: 1, replaced: 2, tidyRemoved: 1, suggested: 1, notes: [] })).toBe(
      "+2 tracks, -1 track, 1 dismissed, 2 replaced, 1 tidied away, 1 suggestion",
    );
    expect(describeChanges({ at: "", status: "ok", added: 0, removed: 0, dismissed: 0, notes: [] })).toBe("no changes");
  });
});

describe("formatJobList", () => {
  it("says on a job's line when it tells less than everything", () => {
    const line = (notify?: string) =>
      formatJobList({
        jobs: [{ job: validateJob({ ...JSON.parse(JSON.stringify(job)), ...(notify && { notify }) }), state: emptyJobState(), recentRuns: [] }],
        invalid: [],
        flags: {},
      });
    expect(line()).not.toContain("tells you");
    expect(line("failures")).toContain("respects your edits, tells you of failures only");
    expect(line("off")).toContain("respects your edits, tells you nothing");
  });

  it("says when there are no jobs", () => {
    expect(formatJobList({ jobs: [], invalid: [], flags: {} })).toMatch(/No jobs yet/);
  });

  it("lists each job with its schedule, recipe and last run", () => {
    const text = formatJobList({
      jobs: [
        {
          job,
          state: {
            ...emptyJobState(),
            playlistId: qid(77),
            nextRunAt: "2026-11-06T07:30:00.000Z",
            lastResult: { at: "2026-10-30T07:30:00.000Z", status: "ok", added: 3, removed: 0, dismissed: 0, notes: [] },
          },
          recentRuns: [],
        },
      ],
      invalid: [{ index: 1, id: "ffffffff", error: "schedule.every must be one of hour, day, week" }],
      flags: { needsSignIn: { since: "x", message: "expired" } },
    });
    expect(text).toContain("a1b2c3d4  Fresh");
    expect(text).toContain("Fridays at 07:30");
    expect(text).toContain("2 artists + 3 similar each");
    expect(text).toContain("released in the last 30 days");
    expect(text).toContain("playlist (77), created by crosstune");
    expect(text).toContain("Upgrade monthly (suggest) · Dedupe every pass");
    expect(text).toContain("ok: +3 tracks");
    expect(text).toContain("next 2026-11-06T07:30:00.000Z");
    expect(text).toMatch(/ffffffff.*schedule\.every/);
    expect(text).toMatch(/sign in again/i);
  });

  it("says when a job's state cannot be read", () => {
    const text = formatJobList({
      jobs: [{ job, state: emptyJobState(), recentRuns: [], stateError: "jobs-state/a1b2c3d4.json cannot be read" }],
      invalid: [],
      flags: {},
    });
    expect(text).toMatch(/skipped: jobs-state\/a1b2c3d4\.json cannot be read/);
  });

  it("shows paused and disabled jobs", () => {
    const text = formatJobList({
      jobs: [
        { job: { ...job, enabled: false }, state: emptyJobState(), recentRuns: [] },
        { job, state: { ...emptyJobState(), paused: { reason: "playlist-deleted", since: "x" } }, recentRuns: [] },
      ],
      invalid: [],
      flags: {},
    });
    expect(text).toMatch(/paused by you/);
    expect(text).toMatch(/playlist was deleted/);
  });
});

describe("formatRunSummary", () => {
  it("words each status", () => {
    expect(formatRunSummary({ status: "nothing-due", reports: [], invalid: [] })).toBe("Nothing is due.");
    expect(formatRunSummary({ status: "busy", reports: [], invalid: [], message: "Another one" })).toBe("Another one");
    expect(formatRunSummary({ status: "needs-sign-in", reports: [], invalid: [], message: "expired" })).toMatch(
      /crosstune login/,
    );
    expect(
      formatRunSummary({
        status: "ran",
        reports: [{ jobId: "a1b2c3d4", name: "Fresh", result: { at: "", status: "ok", added: 1, removed: 0, dismissed: 0, notes: ["note"] } }],
        invalid: [],
      }),
    ).toBe("Fresh: ok: +1 track\n  note");
  });
});

describe("formatPreview", () => {
  it("says what a refresh would do", () => {
    const text = formatPreview("Fresh", {
      createsPlaylist: true,
      add: [
        { trackId: qid(1), source: "album:x" },
        { trackId: qid(2), source: "album:x" },
        { trackId: qid(3), source: "album:y" },
      ],
      remove: [],
      newlyDismissed: [],
      withheldRemovals: 0,
      complete: true,
      notes: [],
      findings: [],
    });
    expect(text).toBe('Would create the playlist "Fresh" and add 3 tracks from 2 releases.');
  });

  it("says when nothing would change", () => {
    expect(
      formatPreview("Fresh", { createsPlaylist: false, add: [], remove: [], newlyDismissed: [], withheldRemovals: 0, complete: true, notes: ["n"], findings: [] }),
    ).toBe('"Fresh" is up to date.\n  n');
  });

  it("lists what the tidy-ups would do", () => {
    expect(
      formatPreview("Fresh", {
        createsPlaylist: false,
        add: [{ trackId: qid(1), source: "playlist:4" }],
        remove: [],
        newlyDismissed: [],
        withheldRemovals: 0,
        complete: true,
        notes: [],
        findings: [{ key: "upgrade:1>2", tidy: "upgrade", summary: "Song: better", mode: "suggest" }],
      }),
    ).toBe('Would add 1 track in "Fresh".\nWould suggest: Song: better');
  });
});

describe("describeSource", () => {
  it("words each kind of source", () => {
    const names = new Map([[qid(4), "Road trip"]]);
    expect(describeSource(undefined)).toBe("No source: only tidied");
    expect(
      describeSource(
        { type: "combined", inputs: [{ type: "playlist", playlistId: qid(4) }, { type: "favourites" }], mode: "merge", keep: "first", order: "shuffle", matchSongs: true },
        names,
      ),
    ).toBe("Combined: Road trip + Favourites (merged, shuffled)");
    expect(describeSource({ type: "follow", playlistId: qid(4), keepRemoved: true }, names)).toBe("Archive of Road trip");
    expect(
      describeSource(
        { type: "combined", inputs: [{ type: "playlist", playlistId: qid(4) }, { type: "favourites" }], mode: "merge", keep: "first", order: "spread", matchSongs: true },
        names,
      ),
    ).toBe("Combined: Road trip + Favourites (merged, shuffled, artists apart)");
    expect(
      describeSource({
        type: "smart",
        from: [{ type: "favourites" }],
        rules: [{ type: "quality", quality: "hires" }, { type: "duration", maxSeconds: 300 }],
        order: "as-listed",
      }),
    ).toBe("Smart: Favourites, hi-res, at most 5:00");
  });

  it("describes each new rule and group in words", () => {
    const names = new Map([[qid(4), "Road trip"], [qid(5), "Gym"]]);
    const smart = (...rules: unknown[]) => ({ type: "smart", from: [{ type: "favourites" }], rules, order: "as-listed" }) as never;
    const road = { type: "playlist", playlistId: qid(4) };
    const gym = { type: "playlist", playlistId: qid(5) };
    expect(describeSource(smart({ type: "explicit", explicit: "only" }, { type: "explicit", explicit: "none" }))).toBe(
      "Smart: Favourites, explicit only, marked not explicit",
    );
    expect(describeSource(smart({ type: "released-within", days: 30 }, { type: "added-within", days: 1 }))).toBe(
      "Smart: Favourites, released in the last 30 days, added in the last 1 day",
    );
    expect(describeSource(smart({ type: "in", inputs: [road, { type: "favourites" }] }, { type: "not-in", inputs: [gym] }), names)).toBe(
      "Smart: Favourites, also in Road trip or Favourites, not in Gym",
    );
    expect(describeSource(smart({ type: "title", terms: ["live", "demo"] }, { type: "album", terms: ["hits"] }))).toBe(
      'Smart: Favourites, title has "live" or "demo", album has "hits"',
    );
    expect(
      describeSource(
        smart({ type: "any", rules: [{ type: "explicit", explicit: "only" }, { type: "not", rule: { type: "title", terms: ["live"] } }] }),
      ),
    ).toBe('Smart: Favourites, any of (explicit only ; not (title has "live"))');
  });

  describe("keeps a large rule set short", () => {
    const smart = (...rules: unknown[]) => ({ type: "smart", from: [{ type: "favourites" }], rules, order: "as-listed" }) as never;
    const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i + 1}`);
    const lists = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "playlist", playlistId: qid(i + 1) }));
    const names = new Map(Array.from({ length: 6 }, (_, i) => [qid(i + 1), `P${i + 1}`] as const));

    it("shows at most 3 terms of a title or album rule", () => {
      expect(describeSource(smart({ type: "title", terms: words(3) }))).toBe('Smart: Favourites, title has "w1" or "w2" or "w3"');
      expect(describeSource(smart({ type: "title", terms: words(5) }))).toBe('Smart: Favourites, title has "w1" or "w2" or "w3" and 2 more');
      expect(describeSource(smart({ type: "album", terms: words(4) }))).toBe('Smart: Favourites, album has "w1" or "w2" or "w3" and 1 more');
    });

    it("shows at most 3 playlists of an in or not-in rule", () => {
      expect(describeSource(smart({ type: "in", inputs: lists(3) }), names)).toBe("Smart: Favourites, also in P1 or P2 or P3");
      expect(describeSource(smart({ type: "in", inputs: lists(5) }), names)).toBe("Smart: Favourites, also in P1 or P2 or P3 and 2 more");
      expect(describeSource(smart({ type: "not-in", inputs: lists(4) }), names)).toBe("Smart: Favourites, not in P1 or P2 or P3 and 1 more");
    });

    it("shows at most 3 rules of a group", () => {
      const q = { type: "explicit", explicit: "only" };
      expect(describeSource(smart({ type: "any", rules: [q, q, q] }))).toBe("Smart: Favourites, any of (explicit only ; explicit only ; explicit only)");
      expect(describeSource(smart({ type: "any", rules: [q, q, q, q, q] }))).toBe(
        "Smart: Favourites, any of (explicit only ; explicit only ; explicit only +2 more)",
      );
    });

    it("shows at most 6 top-level rules", () => {
      const rule = (days: number) => ({ type: "released-within", days });
      const six = [1, 2, 3, 4, 5, 6].map(rule);
      expect(describeSource(smart(...six))).toBe(`Smart: Favourites, ${[1, 2, 3, 4, 5, 6].map((d) => `released in the last ${d === 1 ? "1 day" : `${d} days`}`).join(", ")}`);
      expect(describeSource(smart(...six, rule(7), rule(8)))).toMatch(/, released in the last 6 days \+2 more$/);
    });

    it("stays short for the largest rule set", () => {
      const big = Array.from({ length: 10 }, () => ({ type: "any", rules: Array.from({ length: 20 }, () => ({ type: "title", terms: words(50) })) }));
      expect(describeSource(smart(...big)).length).toBeLessThan(1500);
    });
  });

  it.each([
    ["apply", ", applying your never-list"],
    ["ignore", ", ignoring your never-list"],
  ] as const)("says when a source is set to %s", (never, suffix) => {
    const smart = { type: "smart", from: [{ type: "favourites" }], rules: [{ type: "quality", quality: "hires" }], order: "as-listed" } as const;
    expect(describeSource({ ...smart, never })).toBe(`Smart: Favourites, hi-res${suffix}`);
    expect(describeSource(smart)).toBe("Smart: Favourites, hi-res");
  });
});
