import { describe, expect, it } from "vitest";
import { nextRunAt, retryAt } from "../jobs/schedule.js";
import {
  afterRun,
  afterScheduleChange,
  backupAccount,
  backupFileName,
  describeOutcome,
  failedServices,
  filesToRemove,
  isDue,
  ownFiles,
  sameBackup,
  sameSchedule,
} from "./plan.js";
import type { BackupConfig, BackupOutcome, ServiceOutcome } from "./model.js";

const config: BackupConfig = { directory: "/b", keep: 14, schedule: { every: "day", at: "04:00" } };
const now = new Date("2026-11-27T10:00:00Z");

describe("backupFileName", () => {
  it("names a file by service and UTC date", () => {
    expect(backupFileName("tidal", new Date("2026-11-27T23:30:00-05:00"))).toBe("crosstune-tidal-2026-11-28.json");
  });
});

describe("ownFiles", () => {
  it("knows its own files, newest first, and no others", () => {
    const names = [
      "crosstune-qobuz-2026-11-01.json",
      "crosstune-qobuz-2026-11-03.json",
      "crosstune-tidal-2026-11-02.json",
      "crosstune-qobuz-2026-11-03.json.bak",
      "notes.txt",
      "xcrosstune-qobuz-2026-11-04.json",
      "crosstune-qobuz-2026-1-04.json",
    ];
    expect(ownFiles(names, "qobuz")).toEqual(["crosstune-qobuz-2026-11-03.json", "crosstune-qobuz-2026-11-01.json"]);
  });
});

const backup = (exportedAt: string, title: string): string =>
  JSON.stringify({
    formatVersion: 1,
    exportedAt,
    favourites: { tracks: [{ id: "qobuz:1", title }], albums: [], artists: [] },
    playlists: [],
  });

describe("sameBackup", () => {
  it("says two backups are the same when only their time differs, and not when a song does", () => {
    expect(sameBackup(backup("2026-11-01T00:00:00Z", "A"), backup("2026-11-02T00:00:00Z", "A"))).toBe(true);
    expect(sameBackup(backup("2026-11-01T00:00:00Z", "A"), backup("2026-11-01T00:00:00Z", "B"))).toBe(false);
  });

  it("ignores how the text is laid out", () => {
    const a = backup("x", "A");
    expect(sameBackup(a, JSON.stringify(JSON.parse(a), null, 2))).toBe(true);
    expect(sameBackup('{"favourites":{"a":1,"b":2}}', '{"favourites":{"b":2,"a":1}}')).toBe(true);
  });

  it("says a change in the followed playlists or the account is a change", () => {
    const base = { formatVersion: 1, exportedAt: "x", favourites: { tracks: [], albums: [], artists: [] }, playlists: [] };
    const followed = (name: string) => JSON.stringify({ ...base, followed: [{ id: "spotify:p", name }] });
    expect(sameBackup(followed("A"), followed("A"))).toBe(true);
    expect(sameBackup(followed("A"), followed("B"))).toBe(false);
    expect(sameBackup(followed("A"), JSON.stringify(base))).toBe(false);
    expect(sameBackup(JSON.stringify(base), JSON.stringify({ ...base, account: { id: "spotify:me" } }))).toBe(false);
  });

  it("says a file that is not a backup is not the same", () => {
    for (const bad of ["{", "", "[]"]) {
      expect(sameBackup(bad, bad)).toBe(false);
      expect(sameBackup(backup("x", "A"), bad)).toBe(false);
      expect(sameBackup(bad, backup("x", "A"))).toBe(false);
    }
  });
});

describe("filesToRemove", () => {
  it("removes what is beyond the newest N, of that service only", () => {
    const names = [
      "crosstune-qobuz-2026-11-01.json",
      "crosstune-qobuz-2026-11-02.json",
      "crosstune-qobuz-2026-11-03.json",
      "crosstune-tidal-2026-10-01.json",
      "notes.txt",
    ];
    expect(filesToRemove(names, "qobuz", 2, "crosstune-qobuz-2026-11-03.json")).toEqual(["crosstune-qobuz-2026-11-01.json"]);
    expect(filesToRemove(names, "qobuz", 3, "crosstune-qobuz-2026-11-03.json")).toEqual([]);
  });

  it("keeps the file just written when others are dated after it, and removes the oldest of those", () => {
    const today = "crosstune-qobuz-2026-11-27.json";
    const names = [
      "crosstune-qobuz-2031-01-01.json",
      "crosstune-qobuz-2031-01-02.json",
      "crosstune-qobuz-2031-01-03.json",
      today,
    ];
    expect(filesToRemove(names, "qobuz", 3, today)).toEqual(["crosstune-qobuz-2031-01-01.json"]);
    expect(filesToRemove(names, "qobuz", 1, today)).toEqual([
      "crosstune-qobuz-2031-01-03.json",
      "crosstune-qobuz-2031-01-02.json",
      "crosstune-qobuz-2031-01-01.json",
    ]);
  });

  it("ranks the files dated before the one written ahead of those dated after it", () => {
    const today = "crosstune-qobuz-2026-11-27.json";
    const names = ["crosstune-qobuz-2026-11-25.json", "crosstune-qobuz-2026-11-26.json", today, "crosstune-qobuz-2031-01-01.json"];
    expect(filesToRemove(names, "qobuz", 3, today)).toEqual(["crosstune-qobuz-2031-01-01.json"]);
  });

  it("never names the file written", () => {
    const today = "crosstune-qobuz-2026-11-27.json";
    expect(filesToRemove([today], "qobuz", 1, today)).toEqual([]);
    expect(filesToRemove(["crosstune-qobuz-2031-01-01.json", today], "qobuz", 0, today)).toEqual(["crosstune-qobuz-2031-01-01.json"]);
  });
});

describe("backupAccount", () => {
  it("reads the account a backup names, and nothing from one without it or that does not parse", () => {
    expect(backupAccount(JSON.stringify({ account: { id: "spotify:me" }, favourites: {} }))).toBe("spotify:me");
    expect(backupAccount(JSON.stringify({ favourites: {} }))).toBeUndefined();
    expect(backupAccount(JSON.stringify({ account: { id: 5 }, favourites: {} }))).toBeUndefined();
    expect(backupAccount(JSON.stringify({ account: "spotify:me", favourites: {} }))).toBeUndefined();
    expect(backupAccount("{")).toBeUndefined();
    expect(backupAccount(JSON.stringify({ account: { id: "spotify:me" } }))).toBeUndefined();
  });
});

describe("isDue", () => {
  it("is due without a state, and when its time has come", () => {
    expect(isDue(undefined, now)).toBe(true);
    expect(isDue({ failures: 0 }, now)).toBe(true);
    expect(isDue({ failures: 0, nextRunAt: "2026-11-27T10:00:00.000Z" }, now)).toBe(true);
    expect(isDue({ failures: 0, nextRunAt: "2026-11-27T10:00:01.000Z" }, now)).toBe(false);
  });
});

const outcome = (status: BackupOutcome["status"]): BackupOutcome => ({ at: now.toISOString(), status, services: [] });

describe("afterRun", () => {
  it("schedules the next run after a good one and a retry after a failed one", () => {
    const good = afterRun({ failures: 3 }, config, outcome("ok"), now);
    expect(good).toEqual({
      lastRunAt: now.toISOString(),
      nextRunAt: nextRunAt(config.schedule, now).toISOString(),
      failures: 0,
      serviceFailures: {},
      last: outcome("ok"),
    });
    expect(afterRun(undefined, config, outcome("partial"), now).failures).toBe(0);
    const once = afterRun(undefined, config, outcome("failed"), now);
    expect(once.failures).toBe(1);
    const twice = afterRun(once, config, outcome("failed"), now);
    expect(twice.failures).toBe(2);
    expect(twice.nextRunAt).toBe(retryAt(config.schedule, now, 2).toISOString());
  });

  it("counts each service's failures in a row, and forgets a service the outcome does not name", () => {
    const run = (status: BackupOutcome["status"], ...services: ServiceOutcome[]): BackupOutcome => ({ at: now.toISOString(), status, services });
    const failed = (service: ServiceOutcome["service"]): ServiceOutcome => ({ service, result: "failed", removed: 0, error: "x" });
    const written = (service: ServiceOutcome["service"]): ServiceOutcome => ({ service, result: "written", file: "f", removed: 0 });
    const unchanged = (service: ServiceOutcome["service"]): ServiceOutcome => ({ service, result: "unchanged", removed: 0 });
    const first = afterRun(undefined, config, run("partial", written("qobuz"), failed("tidal")), now);
    expect(first.serviceFailures).toEqual({ qobuz: 0, tidal: 1 });
    expect(first.failures).toBe(0);
    const second = afterRun(first, config, run("partial", written("qobuz"), failed("tidal")), now);
    expect(second.serviceFailures).toEqual({ qobuz: 0, tidal: 2 });
    const third = afterRun(second, config, run("ok", unchanged("qobuz"), written("tidal")), now);
    expect(third.serviceFailures).toEqual({ qobuz: 0, tidal: 0 });
    const gone = afterRun(second, config, run("ok", written("qobuz")), now);
    expect(gone.serviceFailures).toEqual({ qobuz: 0 });
    const allFailed = afterRun(second, config, run("failed", failed("qobuz"), failed("tidal")), now);
    expect(allFailed.serviceFailures).toEqual({ qobuz: 1, tidal: 3 });
    expect(afterRun(second, config, outcome("failed"), now).serviceFailures).toEqual({});
  });
});

describe("failedServices", () => {
  it("names, in the services' order, those that failed twice running or more", () => {
    expect(failedServices(undefined)).toEqual([]);
    expect(failedServices({ failures: 0 })).toEqual([]);
    expect(failedServices({ failures: 0, serviceFailures: { qobuz: 1, tidal: 0 } })).toEqual([]);
    expect(failedServices({ failures: 0, serviceFailures: { spotify: 2, qobuz: 5, tidal: 1 } })).toEqual(["qobuz", "spotify"]);
  });
});

describe("afterScheduleChange", () => {
  const evening = { every: "day", at: "22:00" } as const;

  it("moves the next run to the new schedule", () => {
    const state = { failures: 0, lastRunAt: "2026-11-27T04:00:00.000Z", nextRunAt: "2026-11-28T04:00:00.000Z" };
    expect(afterScheduleChange(state, evening, now)).toEqual({ ...state, nextRunAt: nextRunAt(evening, now).toISOString() });
  });

  it("after failures, keeps a retry that comes first, and takes the new time when it is earlier", () => {
    const soon = { failures: 2, nextRunAt: "2026-11-27T10:30:00.000Z" };
    expect(afterScheduleChange(soon, evening, now)).toEqual(soon);
    const late = { failures: 3, nextRunAt: "2026-11-28T09:00:00.000Z" };
    expect(afterScheduleChange(late, evening, now)).toEqual({ ...late, nextRunAt: nextRunAt(evening, now).toISOString() });
  });

  it("leaves alone a backup that has no state, or no next run yet", () => {
    expect(afterScheduleChange(undefined, evening, now)).toBeUndefined();
    expect(afterScheduleChange({ failures: 0 }, evening, now)).toEqual({ failures: 0 });
  });
});

describe("sameSchedule", () => {
  it("compares how often, when, and on which day", () => {
    expect(sameSchedule({ every: "day", at: "04:00" }, { every: "day", at: "04:00" })).toBe(true);
    expect(sameSchedule({ every: "day", at: "04:00" }, { every: "day", at: "05:00" })).toBe(false);
    expect(sameSchedule({ every: "week", at: "04:00", weekday: 1 }, { every: "week", at: "04:00", weekday: 2 })).toBe(false);
    expect(sameSchedule({ every: "week", at: "04:00", weekday: 1 }, { every: "day", at: "04:00" })).toBe(false);
  });
});

describe("describeOutcome", () => {
  it("describes each outcome", () => {
    expect(
      describeOutcome({
        at: "x",
        status: "partial",
        services: [
          { service: "qobuz", result: "written", file: "crosstune-qobuz-2026-11-27.json", removed: 0 },
          { service: "tidal", result: "written", file: "crosstune-tidal-2026-11-27.json", removed: 2 },
          { service: "spotify", result: "unchanged", removed: 0 },
          { service: "spotify", result: "failed", removed: 0, error: "EACCES" },
        ],
      }),
    ).toEqual([
      "Qobuz: backed up to crosstune-qobuz-2026-11-27.json",
      "TIDAL: backed up to crosstune-tidal-2026-11-27.json, 2 older removed",
      "Spotify: nothing changed since the last backup",
      "Spotify: failed (EACCES)",
    ]);
    expect(describeOutcome({ at: "x", status: "failed", services: [], error: "No music service is connected." })).toEqual([
      "No music service is connected.",
    ]);
  });
});
