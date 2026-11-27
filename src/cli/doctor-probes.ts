/**
 * The real probes of `crosstune doctor`: each a few lines over what crosstune
 * already reads, answering what `doctor.ts`'s checks ask. They read and never
 * write: no file is created, rewritten or migrated, no lock is taken or
 * removed, no sign-in is made or dropped, and the one listener (the port
 * probe) is closed at once. Every text that can reach a result passes through
 * `oneLine`, and no problem carries a piece of a file's content.
 */

import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import * as net from "node:net";
import { hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Accounts } from "../accounts/accounts.js";
import { readBackupConfig } from "../backup/model.js";
import { fetchBundleTokens } from "../services/qobuz/bundle.js";
import { hasSavedSignIn } from "./account-store.js";
import { oneLine, type DoctorProbes } from "./doctor.js";
import { processIsAlive, readLock } from "./file-lock.js";
import { fileJobStore } from "./job-store.js";
import { fileLastPass } from "./last-pass-store.js";
import { fileLinkStore } from "./link-store.js";
import { fileSettings } from "./settings-store.js";
import { DEFAULT_SIGN_IN_PORT } from "./sign-in-listener.js";

export interface KeptFile {
  name: string;
  /** What its content must be: a JSON object, or JSON lines. */
  kind: "json-object" | "jsonl";
  /** Holds a sign-in, an account or a notification token. */
  secret: boolean;
}

/** The files crosstune keeps in its config folder. */
export const KEPT_FILES: readonly KeptFile[] = [
  { name: "session.json", kind: "json-object", secret: true },
  { name: "accounts.json", kind: "json-object", secret: true },
  { name: "settings.json", kind: "json-object", secret: true },
  { name: "jobs.json", kind: "json-object", secret: false },
  { name: "jobs-global.json", kind: "json-object", secret: false },
  { name: "jobs-runs.jsonl", kind: "jsonl", secret: false },
  { name: "links.json", kind: "json-object", secret: false },
  { name: "matches.json", kind: "json-object", secret: false },
  { name: "notify-state.json", kind: "json-object", secret: false },
  { name: "upkeep-state.json", kind: "json-object", secret: false },
  { name: "history.jsonl", kind: "jsonl", secret: false },
  { name: "bundle.json", kind: "json-object", secret: false },
  { name: "last-pass.json", kind: "json-object", secret: false },
];

/** Folders of one JSON object per file: the other sign-ins, and the per-job and per-link state. */
const KEPT_FOLDERS: readonly { folder: string; secret: boolean }[] = [
  { folder: "sessions", secret: true },
  { folder: "jobs-state", secret: false },
  { folder: "links-state", secret: false },
];

export type FileJudgement = { state: "ok" } | { state: "unreadable"; problem: string };

/**
 * Whether a kept file's content is sound, judged by parsing it as its format
 * requires (not by its store's forgiving reader). A JSON file must be an
 * object; a JSON-lines file is unreadable only when it is not empty and no
 * line parses. The problem never quotes the content.
 */
export function judgeFile(name: string, text: string): FileJudgement {
  const kind = KEPT_FILES.find((file) => file.name === name)?.kind ?? "json-object";
  if (kind === "jsonl") {
    const lines = text.split("\n").filter((line) => line.trim().length > 0);
    return lines.length === 0 || lines.some(parses) ? { state: "ok" } : { state: "unreadable", problem: "no line is valid JSON" };
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { state: "ok" }
      : { state: "unreadable", problem: "it does not hold a JSON object" };
  } catch (error) {
    const at = /position (\d+)/.exec(error instanceof Error ? error.message : "")?.[1];
    return { state: "unreadable", problem: `not valid JSON${at === undefined ? "" : ` (at position ${at})`}` };
  }
}

function parses(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

export interface ProbeDeps {
  /** The config folder. */
  dir: string;
  /** Skip everything that reaches the network (and a resume of the sign-ins). */
  offline: boolean;
  /** The accounts as a normal start builds them (the doctor's own, which write nothing but a refreshed sign-in). */
  accounts: Pick<Accounts, "resume" | "view" | "signInEnds">;
  fetch: typeof fetch;
  /** The server running the doctor holds the sign-in port. */
  ownsSignInPort?: boolean;
  /** The web files' folder (default: the one the server serves). */
  webDir?: string;
  /** The sign-in port (default: the sign-in listener's). */
  port?: number;
  now?: () => Date;
}

const SIGN_IN_HOST = "127.0.0.1";

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Run `check` over a guarded read, 0 (or the fallback) when it throws. */
function guarded<T>(fallback: T, read: () => T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

function canAccess(path: string, mode: number): boolean {
  try {
    accessSync(path, mode);
    return true;
  } catch {
    return false;
  }
}

export function realProbes(deps: ProbeDeps): DoctorProbes {
  const { dir } = deps;

  /** The strict reader's complaint about a file its judgement found sound, if any. */
  const strictProblem = (name: string): string | undefined => {
    try {
      if (name === "settings.json") {
        const { problems } = fileSettings(dir).read();
        return problems[0];
      }
      if (name === "jobs.json") {
        const { invalid } = fileJobStore(dir).load();
        return invalid.length === 0 ? undefined : `${invalid.length} job${invalid.length === 1 ? " is" : "s are"} not valid: ${invalid[0]?.error ?? ""}`;
      }
      if (name === "links.json") {
        const { invalid } = fileLinkStore(dir).load();
        return invalid.length === 0 ? undefined : `${invalid.length} link${invalid.length === 1 ? " is" : "s are"} not valid: ${invalid[0]?.error ?? ""}`;
      }
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };

  const fileAnswer = (name: string, secret: boolean): Awaited<ReturnType<DoctorProbes["files"]>>[number] => {
    const path = join(dir, name);
    let mode: number;
    try {
      mode = statSync(path).mode & 0o777;
    } catch (error) {
      return isMissing(error)
        ? { name, state: "missing", secret }
        : { name, state: "unreadable", problem: oneLine(`cannot be examined (${(error as NodeJS.ErrnoException).code ?? "error"})`), secret };
    }
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      return { name, state: "unreadable", problem: oneLine(`cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`), mode, secret };
    }
    const judged = judgeFile(name, text);
    if (judged.state === "unreadable") {
      return { name, state: "unreadable", problem: oneLine(judged.problem), mode, secret };
    }
    const problem = strictProblem(name);
    return problem === undefined ? { name, state: "ok", mode, secret } : { name, state: "unreadable", problem: oneLine(problem), mode, secret };
  };

  const backupConfig = () => readBackupConfig(fileSettings(dir).section("backup").read(), isAbsolute).config;

  return {
    now: deps.now ?? (() => new Date()),
    platform: process.platform,
    nodeVersion: process.version,

    configDir: async () => {
      try {
        const st = statSync(dir);
        return { path: dir, exists: true, mode: st.mode & 0o777, writable: canAccess(dir, constants.W_OK | constants.X_OK) };
      } catch {
        return { path: dir, exists: false, writable: false };
      }
    },

    files: async () => {
      const answers = KEPT_FILES.map((file) => fileAnswer(file.name, file.secret));
      for (const { folder, secret } of KEPT_FOLDERS) {
        const names = guarded<string[]>([], () => readdirSync(join(dir, folder)).filter((name) => name.endsWith(".json")).sort());
        answers.push(...names.map((name) => fileAnswer(`${folder}/${name}`, secret)));
      }
      return answers;
    },

    locks: async () => {
      const names = guarded<string[]>([], () =>
        readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isFile() && entry.name.endsWith(".lock"))
          .map((entry) => entry.name)
          .sort(),
      );
      const here = hostname();
      return names.map((name) => {
        const holder = readLock(join(dir, name));
        return { name, ...(holder !== undefined && { holder }), alive: holder?.host === here ? processIsAlive(holder.pid) : ("unknown" as const) };
      });
    },

    bundle: async () => {
      const path = join(dir, "bundle.json");
      let cachedAt: string | undefined;
      try {
        const stamp = guarded<unknown>(undefined, () => (JSON.parse(readFileSync(path, "utf8")) as { cachedAt?: unknown }).cachedAt);
        cachedAt = new Date(typeof stamp === "number" && Number.isFinite(stamp) ? stamp : statSync(path).mtimeMs).toISOString();
      } catch {
        cachedAt = undefined;
      }
      const base = cachedAt === undefined ? {} : { cachedAt };
      if (deps.offline) {
        return { ...base, fresh: "skipped" as const };
      }
      try {
        await fetchBundleTokens(deps.fetch); // into memory only: a normal start writes the cache
        return { ...base, fresh: "ok" as const };
      } catch (error) {
        return { ...base, fresh: "failed" as const, problem: oneLine(error instanceof Error ? error.message : String(error)) };
      }
    },

    accounts: async () => {
      if (!deps.offline) {
        await deps.accounts.resume();
      }
      const ends = new Map(deps.accounts.signInEnds().map((e) => [e.service as string, e.endsAt]));
      return deps.accounts.view().map((account) => {
        const endsAt = account.endsAt ?? ends.get(account.service);
        const saved = deps.offline && account.status === "signed-out" && hasSavedSignIn(account.service, dir);
        return {
          service: account.service,
          label: account.label,
          status: saved ? ("connected" as const) : account.status,
          ...(saved && { verified: false }),
          ...(endsAt !== undefined && (account.status === "connected" || saved) && { endsAt }),
          ...(account.problem !== undefined && { problem: oneLine(account.problem) }),
        };
      });
    },

    schedule: async () => {
      const managed = guarded(0, () => fileJobStore(dir).load().file.jobs.filter((job) => job.enabled).length);
      const linked = guarded(0, () => fileLinkStore(dir).load().links.filter((link) => link.enabled).length);
      const backup = guarded(0, () => (backupConfig() === undefined ? 0 : 1));
      const lastPassAt = fileLastPass(dir).read();
      return { scheduled: managed + linked + backup, ...(lastPassAt !== undefined && { lastPassAt }) };
    },

    backupDir: async () => {
      const config = guarded<ReturnType<typeof backupConfig>>(undefined, backupConfig);
      if (config === undefined) {
        return { set: false };
      }
      const exists = existsSync(config.directory);
      return { set: true, exists, writable: exists && canAccess(config.directory, constants.W_OK) };
    },

    signInPort: async () => {
      const port = deps.port ?? DEFAULT_SIGN_IN_PORT;
      if (deps.ownsSignInPort === true) {
        return { port, state: "ours" };
      }
      const probe = net.createServer();
      try {
        return await new Promise<{ port: number; state: "free" | "in-use" | "unknown" }>((resolve) => {
          probe.once("error", (error: NodeJS.ErrnoException) => resolve({ port, state: error.code === "EADDRINUSE" ? "in-use" : "unknown" }));
          try {
            probe.listen(port, SIGN_IN_HOST, () => resolve({ port, state: "free" }));
          } catch {
            resolve({ port, state: "unknown" });
          }
        });
      } finally {
        if (probe.listening) {
          await new Promise<void>((resolve) => probe.close(() => resolve()));
        }
      }
    },

    webFiles: async () => ({
      present: existsSync(join(deps.webDir ?? fileURLToPath(new URL("../web/", import.meta.url)), "index.html")),
    }),
  };
}

