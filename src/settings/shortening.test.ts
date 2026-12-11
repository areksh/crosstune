import { describe, expect, it, vi } from "vitest";

import { PREFERENCE_DEFAULTS } from "./preferences.js";
import { confirmShortening, shortened, shorteningMessage } from "./shortening.js";

const base = PREFERENCE_DEFAULTS.kept;

describe("shortened", () => {
  it("is false when nothing changes", () => {
    expect(shortened(base, { ...base })).toBe(false);
  });

  it.each(["snapshotAllDays", "snapshotDailyDays", "snapshotWeeklyDays", "runLogDays"] as const)("is true when %s is lowered, from the defaults too", (field) => {
    expect(shortened(base, { ...base, [field]: base[field] - 1 })).toBe(true);
  });

  it.each(["snapshotAllDays", "snapshotDailyDays", "snapshotWeeklyDays", "runLogDays"] as const)("is false when %s is raised", (field) => {
    expect(shortened(base, { ...base, [field]: base[field] + 1 })).toBe(false);
  });

  it("is true when one is lowered although another is raised", () => {
    expect(shortened(base, { ...base, snapshotWeeklyDays: 730, runLogDays: 30 })).toBe(true);
  });
});

describe("shorteningMessage", () => {
  it("uses the singular for one", () => {
    expect(shorteningMessage({ versions: 1, logEntries: 1 })).toContain("1 snapshot version (as");
    expect(shorteningMessage({ versions: 1, logEntries: 1 })).toContain("1 job log entry.");
    expect(shorteningMessage({ versions: 2, logEntries: 0 })).toContain("2 snapshot versions");
    expect(shorteningMessage({ versions: 2, logEntries: 0 })).toContain("0 job log entries.");
  });
});

describe("confirmShortening", () => {
  const shorter = { ...base, runLogDays: 30 };
  it("is ok when nothing is shortened, without counting", () => {
    const counts = vi.fn();
    expect(confirmShortening(base, { ...base }, false, counts)).toEqual({ kind: "ok" });
    expect(counts).not.toHaveBeenCalled();
  });
  it("is ok when confirmed, without counting", () => {
    const counts = vi.fn();
    expect(confirmShortening(base, shorter, true, counts)).toEqual({ kind: "ok" });
    expect(counts).not.toHaveBeenCalled();
  });
  it("is ok when the shortening would remove nothing", () => {
    expect(confirmShortening(base, shorter, false, () => ({ versions: 0, logEntries: 0 }))).toEqual({ kind: "ok" });
  });
  it("asks with the counts", () => {
    expect(confirmShortening(base, shorter, false, () => ({ versions: 3, logEntries: 0 }))).toEqual({
      kind: "ask",
      message: shorteningMessage({ versions: 3, logEntries: 0 }),
      versions: 3,
      logEntries: 0,
    });
  });
  it("fails when the counting fails", () => {
    expect(
      confirmShortening(base, shorter, false, () => {
        throw new Error("no folder");
      }),
    ).toEqual({ kind: "failed", message: "Could not count what would be removed: no folder" });
  });
});
