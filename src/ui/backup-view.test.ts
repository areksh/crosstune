import { describe, expect, it } from "vitest";

import type { BackupState } from "../backup/model.js";
import { configFrom, scheduleWords, stateLines } from "./backup-view.js";

const format = (date: Date) => `<${date.toISOString()}>`;

describe("scheduleWords", () => {
  it("says a day's and a week's schedule", () => {
    expect(scheduleWords({ every: "day", at: "04:00" })).toBe("every day at 04:00");
    expect(scheduleWords({ every: "week", weekday: 1, at: "03:30" })).toBe("every Monday at 03:30");
    expect(scheduleWords({ every: "week", weekday: 0, at: "23:15" })).toBe("every Sunday at 23:15");
  });
});

describe("stateLines", () => {
  const now = new Date("2026-11-27T10:00:00.000Z");

  it("says it has not run without a last run", () => {
    expect(stateLines(null, now, format)).toEqual(["Not run yet."]);
    expect(stateLines({ failures: 0 }, now, format)).toEqual(["Not run yet."]);
  });

  it("gives the last run, what it did per service, and the next run", () => {
    const state: BackupState = {
      lastRunAt: "2026-11-27T04:00:00.000Z",
      nextRunAt: "2026-11-28T04:00:00.000Z",
      failures: 0,
      last: { at: "2026-11-27T04:00:00.000Z", status: "ok", services: [{ service: "qobuz", result: "unchanged", removed: 0 }] },
    };
    expect(stateLines(state, now, format)).toEqual([
      "Last run <2026-11-27T04:00:00.000Z>",
      "Qobuz: nothing changed since the last backup",
      "Next run <2026-11-28T04:00:00.000Z>",
    ]);
  });

  it("says a next run already past is at the next scheduled pass", () => {
    const state: BackupState = { lastRunAt: "2026-11-26T04:00:00.000Z", nextRunAt: "2026-11-27T04:00:00.000Z", failures: 0 };
    expect(stateLines(state, now, format)).toEqual(["Last run <2026-11-26T04:00:00.000Z>", "Next run at the next scheduled pass"]);
  });
});

describe("configFrom", () => {
  const fields = { directory: " /data/backups ", keep: "7", every: "day", weekday: "1", at: "04:00" };

  it("builds a daily configuration", () => {
    expect(configFrom(fields)).toEqual({ directory: "/data/backups", keep: 7, schedule: { every: "day", at: "04:00" } });
  });

  it("builds a weekly one with the weekday", () => {
    expect(configFrom({ ...fields, every: "week", weekday: "5", at: "03:30" })).toEqual({
      directory: "/data/backups",
      keep: 7,
      schedule: { every: "week", weekday: 5, at: "03:30" },
    });
  });

  it("leaves out an empty number, so the default applies", () => {
    expect(configFrom({ ...fields, keep: " " })).toEqual({ directory: "/data/backups", schedule: { every: "day", at: "04:00" } });
  });

  it("throws the message to show for a bad number", () => {
    for (const keep of ["x", "1.5", "0", "-2", "7 days"]) {
      expect(() => configFrom({ ...fields, keep })).toThrow("How many to keep must be a whole number from 1 to 365.");
    }
  });
});
