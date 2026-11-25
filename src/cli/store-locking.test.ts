/**
 * The stores' read-modify-write under the file lock. Another process is
 * simulated in one process: the lock is held when the store starts, and the
 * store's wait (`pause`) is where the "other process" writes its update and
 * lets go, as `file-lock.test.ts` does for its race.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { tagId, type TrackId } from "../services/ids.js";
import { fileAccountStore } from "./account-store.js";
import { tryAcquireLock, withLockSync } from "./file-lock.js";
import { fileJobStore, fileRunLog } from "./job-store.js";
import { fileLinkStore } from "./link-store.js";
import { fileMatches } from "./match-store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qh-locking-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Hold `file`'s lock; `other` runs when the store first waits, then the lock is let go. */
function otherProcess(file: string, other: () => void) {
  const lock = tryAcquireLock(`${file}.lock`);
  if (lock === undefined) {
    throw new Error("test lock not taken");
  }
  let pauses = 0;
  return {
    pause: () => {
      pauses += 1;
      if (pauses === 1) {
        other();
        lock.release();
      }
    },
    release: () => lock.release(),
  };
}

const q1 = tagId<TrackId>("qobuz", 1);
const q2 = tagId<TrackId>("qobuz", 2);
const t1 = tagId<TrackId>("tidal", "x:1");
const t2 = tagId<TrackId>("tidal", "x:2");

describe("withLockSync", () => {
  it("runs under the lock and lets go after", () => {
    const path = join(dir, "x.lock");
    expect(withLockSync(path, () => existsSync(path))).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  it("lets go when the work throws", () => {
    const path = join(dir, "x.lock");
    expect(() =>
      withLockSync(path, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(existsSync(path)).toBe(false);
  });

  it("fails clearly, not unlocked, when the lock never comes free", () => {
    const path = join(dir, "x.lock");
    const held = tryAcquireLock(path);
    let ran = false;
    expect(() =>
      withLockSync(
        path,
        () => {
          ran = true;
        },
        { waitMs: 50, pause: () => {} },
      ),
    ).toThrow(/x is being written by another crosstune process/);
    expect(ran).toBe(false);
    held?.release();
  });
});

describe("matches", () => {
  it("keeps what another process remembered while it waited for the lock", () => {
    const file = join(dir, "matches.json");
    const { pause } = otherProcess(file, () => {
      writeFileSync(file, JSON.stringify({ version: 1, matches: { tidal: { [q2]: t2 } } }));
    });
    fileMatches(dir, { pause }).remember(q1, "tidal", t1);
    const after = fileMatches(dir);
    expect(after.recall(q1, "tidal")).toBe(t1);
    expect(after.recall(q2, "tidal")).toBe(t2);
  });

  it("writes nothing when the lock stays taken", () => {
    const file = join(dir, "matches.json");
    const { release } = otherProcess(file, () => {});
    expect(() => fileMatches(dir, { waitMs: 50, pause: () => {} }).remember(q1, "tidal", t1)).toThrow(
      /another crosstune process/,
    );
    expect(existsSync(file)).toBe(false);
    release();
  });
});

describe("accounts", () => {
  it("keeps what another process saved while it waited for the lock", () => {
    const file = join(dir, "accounts.json");
    const { pause } = otherProcess(file, () => {
      writeFileSync(file, JSON.stringify({ version: 1, accounts: {}, clientIds: { spotify: "sp-id" } }));
    });
    fileAccountStore(dir, { pause }).saveClientId("tidal", "td-id");
    const after = fileAccountStore(dir);
    expect(after.clientId("tidal")).toBe("td-id");
    expect(after.clientId("spotify")).toBe("sp-id");
  });
});

describe("run log", () => {
  const record = (jobId: string, at: string) => ({ at, jobId, result: { kind: "ok" } }) as never;

  it("keeps a record another process appended while a compaction waited", () => {
    const file = join(dir, "jobs-runs.jsonl");
    const old = record("aaaaaaaa", "2020-01-01T00:00:00Z");
    writeFileSync(file, `${JSON.stringify(old)}\n`);
    const theirs = record("bbbbbbbb", "2026-11-25T10:00:00Z");
    const { pause } = otherProcess(file, () => {
      writeFileSync(file, `${JSON.stringify(old)}\n${JSON.stringify(theirs)}\n`);
    });
    // The old record is outside the window, so this append compacts.
    fileRunLog(dir, { pause }).append(record("cccccccc", "2026-11-25T11:00:00Z"), new Date("2026-11-25T12:00:00Z"));
    const jobs = fileRunLog(dir)
      .read()
      .map((r) => r.jobId)
      .sort();
    expect(jobs).toEqual(["bbbbbbbb", "cccccccc"]);
    expect(readFileSync(file, "utf8")).not.toContain("aaaaaaaa");
  });
});

describe("links and jobs", () => {
  it("a link save keeps the invalid entries as the file is now", () => {
    const file = join(dir, "links.json");
    const { pause } = otherProcess(file, () => {
      writeFileSync(file, JSON.stringify({ version: 1, links: [{ hand: "edited" }] }));
    });
    fileLinkStore(dir, { pause }).save([]);
    expect(JSON.parse(readFileSync(file, "utf8")).links).toEqual([{ hand: "edited" }]);
  });

  it("a link save and a job save fail rather than write unlocked", () => {
    const held = [join(dir, "links.json"), join(dir, "jobs.json")].map((file) => tryAcquireLock(`${file}.lock`));
    const options = { waitMs: 50, pause: () => {} };
    expect(() => fileLinkStore(dir, options).save([])).toThrow(/another crosstune process/);
    expect(() => fileJobStore(dir, options).save({ version: 3, jobs: [] })).toThrow(/another crosstune process/);
    expect(existsSync(join(dir, "links.json"))).toBe(false);
    expect(existsSync(join(dir, "jobs.json"))).toBe(false);
    held.forEach((lock) => lock?.release());
  });
});
