import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { qid } from "../services/ids.test-support.js";
import { emptyJobState, validateJob, type RunResultSummary } from "../jobs/model.js";
import { configDir } from "./config-dir.js";
import {
  fileGlobalStore,
  fileJobStateStore,
  fileJobStore,
  countRunRecordsOlderThan,
  fileRunLog,
  JobsFileError,
  JobStateError,
  type RunRecord,
} from "./job-store.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qh-jobs-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const job = validateJob({
  id: "a1b2c3d4",
  name: "Fresh",
  createdAt: "2026-11-02T10:00:00.000Z",
  kind: "managed-playlist",
  schedule: { every: "day" },
  recipe: {
    type: "new-releases",
    artists: { type: "favourites" },
    window: { type: "last-days", days: 30 },
  },
});

describe("configDir", () => {
  it("honours XDG_CONFIG_HOME", () => {
    expect(configDir({ XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg/crosstune");
  });
});

describe("fileJobStore", () => {
  it("round-trips jobs.json, owner-only", () => {
    const store = fileJobStore(dir);
    store.save({ version: 3, jobs: [job] });
    expect(store.load()).toEqual({ file: { version: 3, jobs: [job] }, invalid: [] });
    expect(statSync(join(dir, "jobs.json")).mode & 0o777).toBe(0o600);
  });

  it("loads an empty list when there is no file", () => {
    expect(fileJobStore(dir).load()).toEqual({ file: { version: 3, jobs: [] }, invalid: [] });
  });

  it("throws on an unparsable file and refuses to overwrite it", () => {
    writeFileSync(join(dir, "jobs.json"), "{ not json");
    const store = fileJobStore(dir);
    expect(() => store.load()).toThrow(JobsFileError);
    expect(() => store.save({ version: 3, jobs: [job] })).toThrow(JobsFileError);
    expect(readFileSync(join(dir, "jobs.json"), "utf8")).toBe("{ not json");
  });

  it("keeps invalid jobs, as they were, when saving the valid ones", () => {
    const broken = { ...job, id: "bbbbbbbb", schedule: { every: "never" } };
    writeFileSync(join(dir, "jobs.json"), JSON.stringify({ version: 1, jobs: [job, broken] }));
    const store = fileJobStore(dir);
    store.save({ version: 3, jobs: [{ ...job, name: "Renamed" }] });
    const raw = JSON.parse(readFileSync(join(dir, "jobs.json"), "utf8")) as { jobs: unknown[] };
    expect(raw.jobs).toEqual([{ ...job, name: "Renamed" }, broken]);
    expect(store.load().invalid).toHaveLength(1);
  });

  it("reports an invalid job and keeps the others", () => {
    writeFileSync(
      join(dir, "jobs.json"),
      JSON.stringify({ version: 1, jobs: [job, { ...job, id: "bbbbbbbb", schedule: { every: "never" } }] }),
    );
    const { file, invalid } = fileJobStore(dir).load();
    expect(file.jobs).toEqual([job]);
    expect(invalid).toHaveLength(1);
  });
});

describe("fileJobStateStore", () => {
  it("round-trips a state and loads the empty state when missing", () => {
    const store = fileJobStateStore(dir);
    expect(store.load("a1b2c3d4")).toEqual(emptyJobState());
    const state = { ...emptyJobState(), playlistId: qid(9), dismissed: [qid(3)] };
    store.save("a1b2c3d4", state);
    expect(store.load("a1b2c3d4")).toEqual(state);
    expect(statSync(join(dir, "jobs-state", "a1b2c3d4.json")).mode & 0o777).toBe(0o600);
    store.remove("a1b2c3d4");
    expect(store.load("a1b2c3d4")).toEqual(emptyJobState());
  });

  it("refuses a corrupt state file rather than starting over", () => {
    const store = fileJobStateStore(dir);
    store.save("a1b2c3d4", emptyJobState());
    writeFileSync(join(dir, "jobs-state", "a1b2c3d4.json"), "{");
    expect(() => store.load("a1b2c3d4")).toThrow(JobStateError);
  });
});

const result: RunResultSummary = { at: "", status: "ok", added: 1, removed: 0, dismissed: qid(0), notes: [] };
const record = (jobId: string, at: string): RunRecord => ({ at, jobId, jobName: jobId, result, durationMs: 5 });

describe("fileRunLog", () => {
  it("reads records newest first, filtered by job", () => {
    const log = fileRunLog(dir);
    log.append(record("a", "2026-11-01T00:00:00.000Z"));
    log.append(record("b", "2026-11-02T00:00:00.000Z"));
    log.append(record("a", "2026-11-03T00:00:00.000Z"));
    expect(log.read("a").map((r) => r.at)).toEqual(["2026-11-03T00:00:00.000Z", "2026-11-01T00:00:00.000Z"]);
    expect(log.read(undefined, 1).map((r) => r.jobId)).toEqual(["a"]);
  });

  it("keeps the last 5000 records and none older than 90 days", () => {
    const now = new Date("2026-11-02T00:00:00.000Z");
    const seeded = Array.from({ length: 5498 }, (_, i) => record("x", new Date(now.getTime() - (5505 - i) * 1000).toISOString()));
    // One write: enough records to sit just under the rewrite threshold, and the old record among the newest lines (so only its age can drop it).
    writeFileSync(join(dir, "jobs-runs.jsonl"), [...seeded, record("old", "2026-07-01T00:00:00.000Z")].map((r) => `${JSON.stringify(r)}\n`).join(""));
    const log = fileRunLog(dir);
    for (let i = 0; i < 6; i += 1) {
      log.append(record("x", new Date(now.getTime() - (6 - i) * 1000).toISOString()), now);
    }
    const all = log.read();
    expect(all).toHaveLength(5000);
    expect(all.some((r) => r.jobId === "old")).toBe(false);
  });

  describe("appending, with a fake clock", () => {
    const now = new Date("2026-11-27T12:00:00.000Z");
    const path = () => join(dir, "jobs-runs.jsonl");
    const lines = () => readFileSync(path(), "utf8").split("\n").filter((line) => line !== "");
    /** `count` records a second apart, the newest a second before `now`, named by their place. */
    const fill = (count: number, extra = "") =>
      writeFileSync(
        path(),
        extra +
          Array.from({ length: count }, (_, i) => `${JSON.stringify(record(`r${i}`, new Date(now.getTime() - (count - i) * 1000).toISOString()))}\n`).join(""),
      );

    it("only appends a line while the file holds no more than the limit and a tenth", () => {
      fill(5498, "garbage\n");
      fileRunLog(dir).append(record("new", now.toISOString()), now);
      expect(lines()).toHaveLength(5500);
      expect(lines()[0]).toBe("garbage"); // not rewritten: a rewrite drops what it cannot read
      expect(lines().at(-1)).toContain('"jobId":"new"');
    });

    it("rewrites the file to the limit, newest kept, when it would hold more than the limit and a tenth", () => {
      fill(5500);
      fileRunLog(dir).append(record("new", now.toISOString()), now);
      const kept = lines();
      expect(kept).toHaveLength(5000);
      expect(kept[0]).toContain('"jobId":"r501"');
      expect(kept.at(-1)).toContain('"jobId":"new"');
    });

    it("drops a record older than 90 days at the next append, however short the file", () => {
      writeFileSync(path(), `${JSON.stringify(record("old", "2026-08-29T11:59:59.000Z"))}\n${JSON.stringify(record("kept", "2026-08-29T12:00:00.000Z"))}\n`);
      fileRunLog(dir).append(record("new", now.toISOString()), now);
      expect(lines().map((line) => JSON.parse(line).jobId)).toEqual(["kept", "new"]);
      // Written otherwise (another key order, another form of time): read in full, dropped the same.
      const { jobId, ...rest } = record("other", "2026-08-29T13:59:59+02:00");
      writeFileSync(path(), `${JSON.stringify({ jobId, ...rest })}\n${JSON.stringify(record("kept", "2026-08-29T12:00:00.000Z"))}\n`);
      fileRunLog(dir).append(record("new", now.toISOString()), now);
      expect(lines().map((line) => JSON.parse(line).jobId)).toEqual(["kept", "new"]);
    });

    it("never reads more than the limit, the newest, though the file holds more", () => {
      fill(5500);
      const log = fileRunLog(dir);
      const all = log.read();
      expect(all).toHaveLength(5000);
      expect(all[0]!.jobId).toBe("r5499");
      expect(all.at(-1)!.jobId).toBe("r500");
      expect(log.read("r10")).toEqual([]);
      expect(log.read("r600").map((r) => r.jobId)).toEqual(["r600"]);
      expect(log.read(undefined, 3).map((r) => r.jobId)).toEqual(["r5499", "r5498", "r5497"]);
    });
  });

  it("skips unreadable lines", () => {
    const log = fileRunLog(dir);
    log.append(record("a", "2026-11-01T00:00:00.000Z"));
    appendFileSync(join(dir, "jobs-runs.jsonl"), "garbage\n");
    expect(log.read()).toHaveLength(1);
  });
});

describe("fileGlobalStore", () => {
  it("round-trips the flags", () => {
    const store = fileGlobalStore(dir);
    expect(store.load()).toEqual({});
    store.save({ needsSignIn: { since: "2026-11-02T00:00:00.000Z", message: "expired" } });
    expect(store.load()).toEqual({ needsSignIn: { since: "2026-11-02T00:00:00.000Z", message: "expired" } });
  });
});

describe("fileRunLog with the days kept from a setting", () => {
  const now = new Date("2026-11-27T12:00:00.000Z");
  const at = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

  it("drops records older than the days it is given, read when it appends", () => {
    let days = 90;
    const log = fileRunLog(dir, {}, () => days);
    log.append(record("a", at(40)), now);
    log.append(record("b", at(10)), now);
    expect(log.read().map((r) => r.jobId)).toEqual(["b", "a"]);
    days = 30;
    log.append(record("c", at(1)), now);
    expect(log.read().map((r) => r.jobId)).toEqual(["c", "b"]);
  });

  it("keeps 90 days when no days are given", () => {
    const log = fileRunLog(dir);
    log.append(record("a", at(89)), now);
    log.append(record("b", at(1)), now);
    expect(log.read()).toHaveLength(2);
  });
});

describe("countRunRecordsOlderThan", () => {
  it("counts the records that are older than the days", () => {
    const now = new Date("2026-11-27T12:00:00.000Z");
    const at = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    const records = [record("a", at(80)), record("b", at(30)), record("c", at(30.5)), record("d", at(1))];
    expect(countRunRecordsOlderThan(records, now, 30)).toBe(2);
    expect(countRunRecordsOlderThan(records, now, 100)).toBe(0);
    expect(countRunRecordsOlderThan([], now, 1)).toBe(0);
  });
});
