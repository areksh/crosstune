import { isAbsolute } from "node:path";
import { describe, expect, it } from "vitest";

import { changedBackup } from "./change.js";
import type { BackupConfig } from "./model.js";

const STORED: BackupConfig = { directory: "/b", keep: 5, schedule: { every: "day", at: "04:00" } };

describe("changedBackup", () => {
  it("needs a folder the first time", () => {
    expect(() => changedBackup(undefined, { keep: 3 }, isAbsolute)).toThrow(
      "Give the folder for the backups: crosstune backup set --dir <folder>",
    );
  });

  it("starts from the defaults", () => {
    expect(changedBackup(undefined, { directory: "/b" }, isAbsolute)).toEqual({
      directory: "/b",
      keep: 14,
      schedule: { every: "day", at: "04:00" },
    });
  });

  it("changes only what it is given", () => {
    expect(changedBackup(STORED, { keep: 30 }, isAbsolute)).toEqual({ ...STORED, keep: 30 });
    expect(changedBackup(STORED, { at: "03:30" }, isAbsolute).schedule).toEqual({ every: "day", at: "03:30" });
  });

  it("a weekly schedule defaults to Monday, and keeps a stored weekday", () => {
    const weekly = changedBackup(STORED, { every: "week" }, isAbsolute);
    expect(weekly.schedule).toEqual({ every: "week", at: "04:00", weekday: 1 });
    expect(changedBackup({ ...weekly }, { at: "05:00" }, isAbsolute).schedule).toEqual({ every: "week", at: "05:00", weekday: 1 });
    expect(changedBackup({ ...weekly, schedule: { every: "week", at: "04:00", weekday: 3 } }, { every: "week" }, isAbsolute).schedule).toEqual({
      every: "week",
      at: "04:00",
      weekday: 3,
    });
  });

  it("every day drops the weekday", () => {
    const weekly: BackupConfig = { ...STORED, schedule: { every: "week", at: "04:00", weekday: 3 } };
    expect(changedBackup(weekly, { every: "day" }, isAbsolute).schedule).toEqual({ every: "day", at: "04:00" });
  });

  it("refuses a weekday on a daily schedule", () => {
    expect(() => changedBackup(STORED, { weekday: 2 }, isAbsolute)).toThrow("--weekday applies only to a weekly schedule");
  });

  it("refuses a folder that is not absolute", () => {
    expect(() => changedBackup(STORED, { directory: "rel" }, isAbsolute)).toThrow("absolute");
  });
});
