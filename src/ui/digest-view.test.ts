import { describe, expect, it } from "vitest";
import { rowLine, type Digest, type DigestRow } from "../jobs/digest.js";
import * as view from "./digest-view.js";
import { foldLabel, headline, quietLine, rowState, rowText } from "./digest-view.js";

function row(over: Partial<DigestRow> = {}): DigestRow {
  return {
    id: "j1", name: "Mix", kind: "managed", passes: 3, ok: 3, failed: 0, paused: 0, conflicts: 0,
    added: 0, removed: 0, replaced: 0, tidyRemoved: 0, dismissed: 0, waiting: 0,
    last: { at: "2026-11-26T10:00:00.000Z", status: "ok" },
    ...over,
  };
}

function digest(totals: Partial<Digest["totals"]> = {}, over: Partial<Digest> = {}): Digest {
  return {
    from: "2026-11-20T10:00:00.000Z", to: "2026-11-27T10:00:00.000Z", days: 7, rows: [], quiet: 0,
    totals: { playlists: 3, passes: 21, added: 0, removed: 0, replaced: 0, failed: 0, conflicts: 0, ...totals },
    ...over,
  };
}

describe("headline", () => {
  it("counts playlists, passes and songs", () => {
    expect(headline(digest({ playlists: 12, passes: 340, added: 48, removed: 17, replaced: 3 }))).toBe(
      "This week: 12 playlists ran 340 times; +48 -17 songs, 3 replaced.",
    );
  });
  it("leaves out the parts that are zero", () => {
    expect(headline(digest({ added: 5 }))).toBe("This week: 3 playlists ran 21 times; +5 songs.");
    expect(headline(digest({ removed: 1 }))).toBe("This week: 3 playlists ran 21 times; -1 song.");
    expect(headline(digest({ replaced: 2 }))).toBe("This week: 3 playlists ran 21 times; 2 replaced.");
  });
  it("says nothing changed when nothing did", () => {
    expect(headline(digest())).toBe("This week: 3 playlists ran 21 times; nothing changed.");
  });
  it("uses singulars", () => {
    expect(headline(digest({ playlists: 1, passes: 1, added: 1 }))).toBe("This week: 1 playlist ran 1 time; +1 song.");
  });
  it("adds the failures", () => {
    expect(headline(digest({ added: 5, failed: 2 }))).toBe("This week: 3 playlists ran 21 times; +5 songs. 2 failed.");
    expect(headline(digest({ failed: 1 }))).toBe("This week: 3 playlists ran 21 times; nothing changed. 1 failed.");
  });
  it("starts from the day the log goes back to, in the given locale", () => {
    const d = digest({ added: 5 }, { since: "2026-11-24T12:00:00.000Z" });
    expect(headline(d, "en-US")).toBe("Since 11/24/2026: 3 playlists ran 21 times; +5 songs.");
    expect(headline(d, "en-GB")).toBe("Since 24/11/2026: 3 playlists ran 21 times; +5 songs.");
  });
  it("says so when no pass ran", () => {
    expect(headline(digest({ playlists: 0, passes: 0 }))).toBe("No scheduled pass ran this week.");
    expect(headline(digest({ playlists: 0, passes: 0 }, { since: "2026-11-24T12:00:00.000Z" }), "en-US")).toBe(
      "No scheduled pass ran this week.",
    );
  });
});

describe("rowText", () => {
  it("is the line the command line and the weekly message print, for every kind of row", () => {
    const rows = [
      row(),
      row({ added: 12, removed: 3, replaced: 2 }),
      row({ passes: 1, added: 1 }),
      row({ removed: 1 }),
      row({ tidyRemoved: 4, dismissed: 2 }),
      row({ failed: 1, ok: 2, last: { at: "x", status: "failed" } }),
      row({ paused: 2, last: { at: "x", status: "paused" } }),
      row({ conflicts: 1, kind: "linked", last: { at: "x", status: "conflict" } }),
      row({ waiting: 1 }),
      row({ added: 9, removed: 2, replaced: 1, dismissed: 3, failed: 2, paused: 1, conflicts: 1, waiting: 4 }),
      row({ added: 5, tidyRemoved: 2 }),
      row({ removed: 3, tidyRemoved: 2 }),
      row({ replaced: 2 }),
      row({ paused: 1, last: { at: "x", status: "paused" } }),
      row({ failed: 1, paused: 1, last: { at: "x", status: "paused" } }),
      row({ failed: 1, ok: 2, last: { at: "x", status: "ok" } }),
      row({ conflicts: 2, kind: "linked", last: { at: "x", status: "conflict" } }),
      row({ conflicts: 1, kind: "linked", added: 2, last: { at: "x", status: "ok" } }),
    ];
    for (const one of rows) {
      expect(rowText(one)).toBe(rowLine(one));
    }
  });
});

describe("rowState", () => {
  it("is failed when the latest pass failed, and paused when it paused the playlist", () => {
    expect(rowState(row({ last: { at: "x", status: "failed" } }))).toBe("failed");
    expect(rowState(row({ last: { at: "x", status: "paused" } }))).toBe("paused");
    expect(rowState(row({ failed: 1, last: { at: "x", status: "paused" } }))).toBe("paused");
  });
  it("is conflict for a linked playlist in conflict at its latest pass", () => {
    expect(rowState(row({ kind: "linked", last: { at: "x", status: "conflict" } }))).toBe("conflict");
    expect(rowState(row({ kind: "linked", conflicts: 1 }))).toBe("changed");
  });
  it("is waiting when suggestions are waiting, else changed", () => {
    expect(rowState(row({ waiting: 2 }))).toBe("waiting");
    expect(rowState(row({ added: 3 }))).toBe("changed");
  });
  it("failed outranks waiting", () => {
    expect(rowState(row({ waiting: 2, last: { at: "x", status: "failed" } }))).toBe("failed");
  });
  it("has no word of its own: the row's text carries the state", () => {
    expect("STATE_WORDS" in view).toBe(false);
  });
});

describe("quietLine", () => {
  it("counts the playlists with nothing to report", () => {
    expect(quietLine(4, false)).toBe("4 ran with nothing to report.");
    expect(quietLine(4, true)).toBe("4 more ran with nothing to report.");
  });
});

describe("foldLabel", () => {
  it("counts the playlists behind the fold", () => {
    expect(foldLabel(8)).toBe("Show 8 playlists");
    expect(foldLabel(1)).toBe("Show 1 playlist");
  });
});
