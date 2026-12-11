import { describe, expect, it } from "vitest";

import { PREFERENCE_DEFAULTS } from "./preferences.js";
import { shortened } from "./shortening.js";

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
