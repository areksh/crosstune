/**
 * The job files under `$XDG_CONFIG_HOME/crosstune/` (see ADR-0007):
 *
 * - `jobs.json` -- definitions, written by the CLI and the web UI;
 * - `jobs-state/<id>.json` -- each job's state, written by the runner;
 * - `jobs-runs.jsonl` -- the run log, appended to and compacted on write;
 * - `jobs-global.json` -- flags that stop every job (signed out, bundle broken).
 *
 * All owner-only. Whole-file writes go through a temporary file and a rename,
 * so a crash never leaves one half-written.
 */

import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { emptyJobState, parseJobsFile, parseJobState, type JobsFile } from "../jobs/model.js";
import {
  JobsFileError,
  JobStateError,
  countRunRecordsOlderThan,
  RUN_LOG_LIMITS,
  type GlobalFlags,
  type GlobalStore,
  type JobStateStore,
  type JobStore,
  type RunLog,
  type RunRecord,
} from "../jobs/stores.js";
import { configDir } from "./config-dir.js";
import { withLockSync, type SyncLockOptions } from "./file-lock.js";

export {
  countRunRecordsOlderThan,
  JobsFileError,
  JobStateError,
  type GlobalFlags,
  type GlobalStore,
  type JobStateStore,
  type JobStore,
  type RunLog,
  type RunRecord,
};

function writeAtomically(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  renameSync(temporary, path);
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

export function fileJobStore(dir: string = configDir(), lockOptions: SyncLockOptions = {}): JobStore {
  const path = join(dir, "jobs.json");
  const read = (): { raw: unknown; parsed: ReturnType<JobStore["load"]> } | undefined => {
    const text = readText(path);
    if (text === undefined) {
      return undefined;
    }
    try {
      const raw: unknown = JSON.parse(text);
      return { raw, parsed: parseJobsFile(raw) };
    } catch (error) {
      throw new JobsFileError(
        `${path} cannot be read (${error instanceof Error ? error.message : String(error)}); fix or remove it`,
      );
    }
  };
  return {
    load: () => read()?.parsed ?? { file: { version: 3, jobs: [] }, invalid: [] },
    save: (file: JobsFile) => {
      // Refuse to overwrite a file we cannot read, and keep the jobs that
      // failed validation as they were (a hand edit to fix, not to lose).
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      withLockSync(`${path}.lock`, () => {
        const current = read();
        const entries = (current?.raw as { jobs?: unknown[] } | undefined)?.jobs ?? [];
        const invalid = (current?.parsed.invalid ?? []).map(({ index }) => entries[index]);
        writeAtomically(path, `${JSON.stringify({ ...file, jobs: [...file.jobs, ...invalid] }, null, 2)}\n`);
      }, lockOptions);
    },
  };
}

export function fileJobStateStore(dir: string = configDir()): JobStateStore {
  const pathOf = (id: string): string => {
    if (!/^[0-9a-f]{8}$/.test(id)) {
      throw new Error(`invalid job id ${id}`);
    }
    return join(dir, "jobs-state", `${id}.json`);
  };
  return {
    load: (id) => {
      let text: string | undefined;
      try {
        text = readText(pathOf(id));
        return text === undefined ? emptyJobState() : parseJobState(JSON.parse(text));
      } catch (error) {
        throw new JobStateError(
          `${pathOf(id)} cannot be read (${error instanceof Error ? error.message : String(error)}); fix or remove it`,
        );
      }
    },
    save: (id, state) => writeAtomically(pathOf(id), `${JSON.stringify(state, null, 2)}\n`),
    remove: (id) => rmSync(pathOf(id), { force: true }),
  };
}

function parseRunRecords(text: string): RunRecord[] {
  const records: RunRecord[] = [];
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) {
      continue;
    }
    try {
      const value = JSON.parse(line) as RunRecord;
      if (typeof value.at === "string" && typeof value.jobId === "string" && typeof value.result === "object") {
        records.push(value);
      }
    } catch {
      // Skip a line we cannot read.
    }
  }
  return records;
}

const AT = '{"at":"';

/** `toISOString`'s form, `2026-11-27T12:00:00.000Z`, in which an earlier time sorts first as text. */
const isCanonical = (at: string): boolean => at.length === 24 && at[10] === "T" && at[23] === "Z" && at[4] === "-";

/**
 * Whether a run-log line holds a record older than `cutoff` (in `toISOString`'s
 * form), read without parsing the whole record when the line starts as this
 * code writes it. A line that cannot be read is not: the next rewrite drops it.
 */
function olderThan(line: string, cutoff: string): boolean {
  let at: unknown;
  if (line.startsWith(AT)) {
    const end = line.indexOf('"', AT.length);
    at = end < 0 ? undefined : line.slice(AT.length, end);
  } else {
    try {
      const value: unknown = JSON.parse(line);
      at = typeof value === "object" && value !== null ? (value as { at?: unknown }).at : undefined;
    } catch {
      return false;
    }
  }
  if (typeof at !== "string") {
    return false;
  }
  return isCanonical(at) ? at < cutoff : Date.parse(at) < Date.parse(cutoff);
}

/**
 * The run log, one JSON record a line, oldest first. An append adds a line;
 * the file is rewritten (under its lock, newest kept) only when it would hold
 * more than the limit and a tenth, or holds a record older than the limit in
 * days: then it is cut back to the limit and the cutoff. A read never sees
 * that slack: it gives at most the limit's newest records.
 */
export function fileRunLog(
  dir: string = configDir(),
  lockOptions: SyncLockOptions = {},
  /** How many days of records to keep, asked at each append (the saved preference). */
  days: () => number = () => RUN_LOG_LIMITS.days,
): RunLog {
  const path = join(dir, "jobs-runs.jsonl");
  const readAll = (): RunRecord[] => parseRunRecords(readText(path) ?? "");
  return {
    append: (record, now = new Date()) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      // A rewrite is made from what it read: under a lock, so an append by
      // another process cannot fall between that read and the rename.
      withLockSync(`${path}.lock`, () => {
        const text = readText(path) ?? "";
        const lines = text.split("\n").filter((line) => line.trim().length > 0);
        const cutoff = now.getTime() - days() * 86_400_000;
        const cutoffAt = new Date(cutoff).toISOString();
        const tooMany = lines.length + 1 > RUN_LOG_LIMITS.lines * (1 + RUN_LOG_LIMITS.slack);
        if (tooMany || Date.parse(record.at) < cutoff || lines.some((line) => olderThan(line, cutoffAt))) {
          const kept = [...parseRunRecords(text), record].filter((r) => Date.parse(r.at) >= cutoff).slice(-RUN_LOG_LIMITS.lines);
          writeAtomically(path, kept.map((r) => `${JSON.stringify(r)}\n`).join(""));
        } else {
          appendFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
        }
      }, lockOptions);
    },
    read: (jobId, limit = Infinity) =>
      readAll()
        .slice(-RUN_LOG_LIMITS.lines)
        .filter((r) => jobId === undefined || r.jobId === jobId)
        .reverse()
        .slice(0, limit),
  };
}

export function fileGlobalStore(dir: string = configDir()): GlobalStore {
  const path = join(dir, "jobs-global.json");
  return {
    load: () => {
      try {
        const value: unknown = JSON.parse(readText(path) ?? "{}");
        return typeof value === "object" && value !== null ? (value as GlobalFlags) : {};
      } catch {
        return {};
      }
    },
    save: (flags) => writeAtomically(path, `${JSON.stringify(flags, null, 2)}\n`),
  };
}
