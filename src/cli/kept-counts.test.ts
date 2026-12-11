import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RunResultSummary } from "../jobs/model.js";
import { PREFERENCE_DEFAULTS } from "../settings/preferences.js";
import { fileRunLog, type RunRecord } from "./job-store.js";
import { keptCounts } from "./kept-counts.js";
import { fileSnapshotStore } from "./snapshot-store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kept-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const NOW = new Date(2026, 10, 27, 12, 0, 0);
const daysAgo = (days: number): string => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const current = PREFERENCE_DEFAULTS.kept;
const result: RunResultSummary = { at: "", status: "ok", added: 0, removed: 0, dismissed: [], notes: [] };
const record = (id: string, days: number): RunRecord => ({ at: daysAgo(days), jobId: id, jobName: id, result, durationMs: 1 });

const seedList = (id: string, agesInDays: number[]): void => {
  fileSnapshotStore(dir).save({
    key: { service: "qobuz", kind: "playlist", id },
    versions: agesInDays.map((d, i) => ({ at: daysAgo(d), name: "Mix", ids: [`qobuz:${i}`] })),
    songs: Object.fromEntries(agesInDays.map((_, i) => [`qobuz:${i}`, {}])),
  });
};

describe("keptCounts", () => {
  const next = { snapshotAllDays: 2, snapshotDailyDays: 20, snapshotWeeklyDays: 100, runLogDays: 45 };

  it("counts nothing for an empty config folder", () => {
    expect(keptCounts(dir, current, next, NOW)).toEqual({ versions: 0, logEntries: 0, logDays: 0 });
  });

  it("counts the versions and run-log entries the proposed values would remove, and writes nothing", () => {
    // 42 and 40 days ago share a local week (Fri 16 Oct and Sun 18 Oct 2026): the earlier goes. 200 days is past 100.
    seedList("qobuz:1", [42, 40, 5, 4, 0]);
    seedList("qobuz:2", [200, 0]);
    const log = fileRunLog(dir);
    for (const [id, days] of [["a", 80], ["b", 50], ["c", 10], ["d", 1]] as const) log.append(record(id, days), NOW);
    const logFile = join(dir, "jobs-runs.jsonl");
    const logBefore = readFileSync(logFile, "utf8");
    const listBefore = JSON.stringify(fileSnapshotStore(dir).keys().map((k) => fileSnapshotStore(dir).load(k)));

    expect(keptCounts(dir, current, next, NOW)).toEqual({ versions: 2, logEntries: 2, logDays: 35 });
    expect(readFileSync(logFile, "utf8")).toBe(logBefore);
    expect(JSON.stringify(fileSnapshotStore(dir).keys().map((k) => fileSnapshotStore(dir).load(k)))).toBe(listBefore);
  });

  it("counts none when the proposed values keep everything stored", () => {
    seedList("qobuz:1", [42, 40, 5, 0]);
    fileRunLog(dir).append(record("a", 80), NOW);
    expect(keptCounts(dir, current, current, NOW)).toEqual({ versions: 0, logEntries: 0, logDays: 0 });
  });

  it("skips a snapshot file that cannot be read, and a run log with no file", () => {
    mkdirSync(join(dir, "snapshots", "qobuz"), { recursive: true });
    writeFileSync(join(dir, "snapshots", "qobuz", "playlist-x-00000000.json"), "{broken");
    seedList("qobuz:1", [42, 40, 5, 4, 0]);
    expect(keptCounts(dir, current, next, NOW)).toEqual({ versions: 1, logEntries: 0, logDays: 0 });
  });
});
