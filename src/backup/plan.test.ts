import { describe, expect, it } from "vitest";
import { nextRunAt, retryAt } from "../jobs/schedule.js";
import {
  afterRun,
  backupFileName,
  describeOutcome,
  filesToRemove,
  isDue,
  ownFiles,
  sameBackup,
} from "./plan.js";
import type { BackupConfig, BackupOutcome } from "./model.js";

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
    expect(filesToRemove(names, "qobuz", 2)).toEqual(["crosstune-qobuz-2026-11-01.json"]);
    expect(filesToRemove(names, "qobuz", 3)).toEqual([]);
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
      last: outcome("ok"),
    });
    expect(afterRun(undefined, config, outcome("partial"), now).failures).toBe(0);
    const once = afterRun(undefined, config, outcome("failed"), now);
    expect(once.failures).toBe(1);
    const twice = afterRun(once, config, outcome("failed"), now);
    expect(twice.failures).toBe(2);
    expect(twice.nextRunAt).toBe(retryAt(config.schedule, now, 2).toISOString());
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
