import { describe, expect, it } from "vitest";

import { DEFAULT_SNAPSHOT_SCHEDULE, readSnapshotsConfig, snapshotsConfig } from "./settings.js";

describe("the snapshots settings", () => {
  it("is off when the section is absent", () => {
    expect(readSnapshotsConfig(undefined)).toEqual({ problems: [] });
  });

  it("has a default schedule of every day at 04:30", () => {
    expect(DEFAULT_SNAPSHOT_SCHEDULE).toEqual({ every: "day", at: "04:30" });
    expect(snapshotsConfig({})).toEqual({ schedule: { every: "day", at: "04:30" } });
  });

  it("takes a time of day", () => {
    expect(snapshotsConfig({ schedule: { every: "day", at: "03:15" } })).toEqual({ schedule: { every: "day", at: "03:15" } });
  });

  it.each([
    ["not an object", 5],
    ["an unknown key", { schedule: { every: "day", at: "04:30" }, extra: 1 }],
    ["a weekly schedule", { schedule: { every: "week", at: "04:30", weekday: 1 } }],
    ["an hourly schedule", { schedule: { every: "hour" } }],
    ["a bad time", { schedule: { every: "day", at: "25:00" } }],
  ])("refuses %s", (_name, raw) => {
    expect(() => snapshotsConfig(raw)).toThrow();
  });

  it("reads leniently: an unusable section is no snapshots, with a reason", () => {
    const read = readSnapshotsConfig({ schedule: { every: "day", at: "nope" } });
    expect(read.config).toBeUndefined();
    expect(read.problems).toHaveLength(1);
    expect(readSnapshotsConfig({ schedule: { every: "day", at: "05:00" } }).config).toEqual({ schedule: { every: "day", at: "05:00" } });
  });
});
