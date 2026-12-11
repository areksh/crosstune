/**
 * The real probes of `crosstune doctor`: each a few lines over what crosstune
 * already reads, answering what `doctor.ts`'s checks ask. They read, and write
 * nothing: no file is created, rewritten or migrated, no lock is taken or
 * removed, no sign-in is made or dropped (the accounts' own refresh aside, see
 * `doctor-accounts.ts`), and the one listener (the port probe) is closed at
 * once. Every text that can reach a result passes through `oneLine`, and no
 * problem carries a piece of a file's content.
 *
 * The config folder is local by definition, so its probes read it with
 * synchronous calls; the backup folder may be on a mount that hangs, so its
 * probe is asynchronous and the time limit can cut it off.
 */

import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync, type Stats } from "node:fs";
import { access, stat } from "node:fs/promises";
import * as net from "node:net";
import { hostname } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Accounts } from "../accounts/accounts.js";
import { readBackupConfig } from "../backup/model.js";
import { fetchBundleTokens } from "../services/qobuz/bundle.js";
import { hasSavedSignIn } from "./account-store.js";
import { parseJobState } from "../jobs/model.js";
import { oneLine, withoutAdvice, type AccountAnswer, type DoctorProbes, type FileAnswer, type Owner } from "./doctor.js";
import { processIsAlive, readLock } from "./file-lock.js";
import { fileJobStore } from "./job-store.js";
import { fileLastPass } from "./last-pass-store.js";
import { fileLinkStore, isLinkStateShape } from "./link-store.js";
import { linksOnDisk, standingAttention } from "./pass-facts.js";
import { SourceError } from "../sources/errors.js";
import { cacheFolderSize, sourceRegistry, type SourceRegistry } from "./source-store.js";
import { DEFAULT_MAX_MEGABYTES } from "../settings/cache.js";
import { fileCacheSettings } from "./cache-store.js";
import { fileSettings } from "./settings-store.js";
import { isHistoryShape } from "./snapshot-store.js";
import { DEFAULT_SIGN_IN_PORT } from "./sign-in-listener.js";
import { count } from "./text.js";

export interface KeptFile {
  name: string;
  /** What its content must be: a JSON object, or JSON lines. */
  kind: "json-object" | "jsonl";
  /** Holds a sign-in or a notification token. */
  secret: boolean;
  /** What moving it aside costs, as a short phrase. */
  cost: string;
}

const SIGN_IN_AGAIN = "you will sign in again";
const WRITTEN_AGAIN = "nothing is lost; crosstune writes it again";

/** The files crosstune keeps in its config folder. */
export const KEPT_FILES: readonly KeptFile[] = [
  { name: "session.json", kind: "json-object", secret: true, cost: SIGN_IN_AGAIN },
  { name: "accounts.json", kind: "json-object", secret: false, cost: "crosstune forgets which accounts it knew" },
  { name: "settings.json", kind: "json-object", secret: true, cost: "your never-list, notifications, backup and defaults are reset" },
  { name: "jobs.json", kind: "json-object", secret: false, cost: "every managed playlist's definition is lost" },
  { name: "jobs-global.json", kind: "json-object", secret: false, cost: WRITTEN_AGAIN },
  { name: "jobs-runs.jsonl", kind: "jsonl", secret: false, cost: WRITTEN_AGAIN },
  { name: "links.json", kind: "json-object", secret: false, cost: "the link is lost" },
  { name: "matches.json", kind: "json-object", secret: false, cost: "remembered matches are asked again" },
  { name: "notify-state.json", kind: "json-object", secret: false, cost: WRITTEN_AGAIN },
  { name: "upkeep-state.json", kind: "json-object", secret: false, cost: WRITTEN_AGAIN },
  { name: "snapshots-state.json", kind: "json-object", secret: false, cost: WRITTEN_AGAIN },
  { name: "history.jsonl", kind: "jsonl", secret: false, cost: "History and undo are emptied" },
  { name: "bundle.json", kind: "json-object", secret: false, cost: WRITTEN_AGAIN },
  { name: "last-pass.json", kind: "json-object", secret: false, cost: WRITTEN_AGAIN },
];

/**
 * Folders of one JSON object per file: the other sign-ins, and the per-job and per-link state;
 * `nested` ones hold a folder for each service (the versions of each list).
 */
export const KEPT_FOLDERS: readonly { folder: string; secret: boolean; cost: string; nested?: true }[] = [
  { folder: "sessions", secret: true, cost: SIGN_IN_AGAIN },
  { folder: "jobs-state", secret: false, cost: "that playlist forgets what it added and what you removed" },
  { folder: "links-state", secret: false, cost: "the link forgets what both sides held, and may put back songs you removed" },
  { folder: "snapshots", secret: false, cost: "the versions kept of that list are lost", nested: true },
];

/** How long one service's resume may take inside the accounts probe (the probe's own limit is the backstop). */
export const SERVICE_LIMIT_MS = 8_000;

export type FileJudgement = { state: "ok" } | { state: "unreadable"; problem: string };

/**
 * Whether a kept file's content is sound, judged by parsing it as its format
 * requires (not by its store's forgiving reader). A JSON file must be an
 * object; a job's or a link's state must also have the shape its store's
 * loader accepts (the same validation); a JSON-lines file is unreadable only
 * when it is not empty and no line parses. The problem never quotes the content.
 */
export function judgeFile(name: string, text: string): FileJudgement {
  const kind = KEPT_FILES.find((file) => file.name === name)?.kind ?? "json-object";
  if (kind === "jsonl") {
    const lines = text.split("\n").filter((line) => line.trim().length > 0);
    return lines.length === 0 || lines.some(parses) ? { state: "ok" } : { state: "unreadable", problem: "no line is valid JSON" };
  }
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { state: "unreadable", problem: "it does not hold a JSON object" };
    }
    return stateShape(name, value);
  } catch (error) {
    const at = /position (\d+)/.exec(error instanceof Error ? error.message : "")?.[1];
    return { state: "unreadable", problem: `not valid JSON${at === undefined ? "" : ` (at position ${at})`}` };
  }
}

/** A job's or a link's state judged as its store's loader judges it; any other file is ok here. */
function stateShape(name: string, value: object): FileJudgement {
  if (name.startsWith("jobs-state/")) {
    try {
      parseJobState(value);
      return { state: "ok" };
    } catch {
      return { state: "unreadable", problem: "it does not hold a managed playlist's state" };
    }
  }
  if (name.startsWith("links-state/") && !isLinkStateShape(value)) {
    return { state: "unreadable", problem: "it does not hold a linked playlist's state" };
  }
  if (name.startsWith("snapshots/") && !isHistoryShape(value)) {
    return { state: "unreadable", problem: "it does not hold a list's versions" };
  }
  return { state: "ok" };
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
  /** The cache folder; none: the cache is not checked. */
  cacheRoot?: string;
  /** Skip everything that reaches the network (and a resume of the sign-ins). */
  offline: boolean;
  /** The accounts as a normal start builds them (the doctor's own, which write nothing but a refreshed sign-in). */
  accounts: Pick<Accounts, "resumeOne" | "view" | "signInEnds">;
  fetch: typeof fetch;
  /** The server running the doctor holds the sign-in port. */
  ownsSignInPort?: boolean;
  /** The web files' folder (default: the one the server serves). */
  webDir?: string;
  /** The sign-in port (default: the sign-in listener's). */
  port?: number;
  now?: () => Date;
  /** What the Playlists check takes from the saved schedule choices (see `standingAttention`). */
  attention?: { signInWarnMs?: number; failuresBeforeTelling?: number };
  /** The user to compare owners with (default: the process's own, where the platform has one). */
  uid?: number;
  /** How long each service's resume may take (default {@link SERVICE_LIMIT_MS}). */
  serviceLimitMs?: number;
  /**
   * The process's source registry (one MusicBrainz limiter for the whole
   * process). Without it the probes build their own, which only a process with
   * none of its own should do.
   */
  sources?: SourceRegistry;
}

const SIGN_IN_HOST = "127.0.0.1";

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** What `read` gives, or `fallback` when it throws. */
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


/** What a strict reader says of a file its judgement found sound: entries it skips, or that it cannot read it at all. */
type StrictReading = { skipped: number; reason: string } | { unreadable: string } | undefined;

function strictReading(dir: string, name: string): StrictReading {
  const skipped = (reasons: readonly string[]): StrictReading => (reasons.length === 0 ? undefined : { skipped: reasons.length, reason: reasons[0] ?? "" });
  try {
    if (name === "settings.json") {
      return skipped(fileSettings(dir).read().problems);
    }
    if (name === "jobs.json") {
      return skipped(fileJobStore(dir).load().invalid.map((job) => job.error));
    }
    if (name === "links.json") {
      return skipped(fileLinkStore(dir).load().invalid.map((link) => link.error));
    }
    return undefined;
  } catch (error) {
    return { unreadable: withoutAdvice(error instanceof Error ? error.message : String(error)) };
  }
}

/** A guarded wait: true when `work` settles within `ms`, false when it does not. The timer never outlives the call. */
async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function realProbes(deps: ProbeDeps): DoctorProbes {
  const { dir } = deps;
  const uid = deps.uid ?? process.getuid?.();
  const ownerOf = (st: Stats): { owner?: Owner } => (uid === undefined ? {} : { owner: st.uid === uid ? "you" : "other" });

  let ownRegistry: SourceRegistry | undefined;
  const sources = (): SourceRegistry => deps.sources ?? (ownRegistry ??= sourceRegistry({ dir, fetch: deps.fetch }));
  const kindOf = (error: unknown) => (error instanceof SourceError ? error.kind : ("unavailable" as const));

  const fileAnswer = (name: string, secret: boolean, cost: string): FileAnswer => {
    const path = join(dir, name);
    let st: Stats;
    try {
      st = statSync(path);
    } catch (error) {
      return isMissing(error)
        ? { name, state: "missing", secret, cost }
        : { name, state: "unreadable", problem: oneLine(`cannot be examined (${(error as NodeJS.ErrnoException).code ?? "error"})`), secret, cost };
    }
    const known = { mode: st.mode & 0o777, secret, cost, ...ownerOf(st) };
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      return { name, state: "unreadable", problem: oneLine(`cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`), ...known };
    }
    const judged = judgeFile(name, text);
    if (judged.state === "unreadable") {
      return { name, state: "unreadable", problem: oneLine(judged.problem), ...known };
    }
    const strict = strictReading(dir, name);
    if (strict === undefined) {
      return { name, state: "ok", ...known };
    }
    return "unreadable" in strict
      ? { name, state: "unreadable", problem: oneLine(strict.unreadable), ...known }
      : { name, state: "partly", problem: oneLine(strict.reason), skipped: strict.skipped, ...known };
  };

  const backupConfig = () => readBackupConfig(fileSettings(dir).section("backup").read(), isAbsolute).config;

  return {
    now: deps.now ?? (() => new Date()),
    platform: process.platform,
    nodeVersion: process.version,

    configDir: async () => {
      try {
        const st = statSync(dir);
        return { path: dir, exists: true, mode: st.mode & 0o777, writable: canAccess(dir, constants.W_OK | constants.X_OK), ...ownerOf(st) };
      } catch {
        return { path: dir, exists: false, writable: false };
      }
    },

    files: async () => {
      const answers = KEPT_FILES.map((file) => fileAnswer(file.name, file.secret, file.cost));
      for (const { folder, secret, cost, nested } of KEPT_FOLDERS) {
        const jsonIn = (sub: string): string[] => guarded<string[]>([], () => readdirSync(join(dir, sub)).filter((name) => name.endsWith(".json")).sort());
        const folders = nested === true
          ? guarded<string[]>([], () => readdirSync(join(dir, folder), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => `${folder}/${entry.name}`).sort())
          : [folder];
        for (const sub of folders) {
          answers.push(...jsonIn(sub).map((name) => fileAnswer(`${sub}/${name}`, secret, cost)));
        }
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
      // Offline, or with no Qobuz sign-in saved (nothing would use it), the network is not touched.
      if (deps.offline || !hasSavedSignIn("qobuz", dir)) {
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
      // Each service resumed on its own, with its own limit: one slow service is that service's "could not check".
      const late = new Set<string>();
      const limitMs = deps.serviceLimitMs ?? SERVICE_LIMIT_MS;
      if (!deps.offline) {
        await Promise.all(
          deps.accounts.view().map(async ({ service }) => {
            if (!(await within(deps.accounts.resumeOne(service), limitMs))) {
              late.add(service);
            }
          }),
        );
      }
      const ends = new Map(deps.accounts.signInEnds().map((e) => [e.service as string, e.endsAt]));
      return deps.accounts.view().map((account): AccountAnswer => {
        const saved = hasSavedSignIn(account.service, dir);
        const base = { service: account.service, label: account.label, saved };
        if (late.has(account.service)) {
          return { ...base, status: "unchecked", problem: `no answer within ${count(Math.max(1, Math.ceil(limitMs / 1000)), "second")}` };
        }
        const endsAt = account.endsAt ?? ends.get(account.service);
        const savedOnly = deps.offline && account.status === "signed-out" && saved;
        return {
          ...base,
          status: savedOnly ? "connected" : account.status,
          ...(savedOnly && { verified: false }),
          ...(endsAt !== undefined && (account.status === "connected" || savedOnly) && { endsAt }),
          ...(account.problem !== undefined && { problem: oneLine(account.problem) }),
          ...(account.problemKind !== undefined && { problemKind: oneLine(account.problemKind, 40) }),
        };
      });
    },

    // As `jobs digest` gathers them, from the files alone: no pass, no lock, no write, nothing sent.
    // A file they are kept in that cannot be read (the Kept files check names it) is its own answer.
    attention: async () => {
      let lines: string[];
      try {
        lines = standingAttention(dir, deps.accounts, linksOnDisk(dir), deps.attention);
      } catch {
        return { state: "unreadable" as const };
      }
      return { state: "read" as const, lines: lines.map((line) => oneLine(line)) };
    },

    schedule: async () => {
      const managed = guarded(0, () => fileJobStore(dir).load().file.jobs.filter((job) => job.enabled).length);
      const linked = guarded(0, () => fileLinkStore(dir).load().links.filter((link) => link.enabled).length);
      const backup = guarded(0, () => (backupConfig() === undefined ? 0 : 1));
      const lastPassAt = fileLastPass(dir).read();
      return { scheduled: managed + linked + backup, ...(lastPassAt !== undefined && { lastPassAt }) };
    },

    ...(deps.cacheRoot !== undefined && { cache: async () => {
      const root = deps.cacheRoot!;
      const maxBytes = guarded(DEFAULT_MAX_MEGABYTES, () => fileCacheSettings(dir).read().maxMegabytes) * 1_000_000;
      // Written to where it is, or made in the nearest folder that is (a probe writes nothing).
      let nearest = root;
      while (!existsSync(nearest) && dirname(nearest) !== nearest) {
        nearest = dirname(nearest);
      }
      const writable = await access(nearest, constants.W_OK).then(
        () => true,
        () => false,
      );
      return { writable, sizeBytes: guarded(0, () => cacheFolderSize(root)), maxBytes };
    } }),

    backupDir: async () => {
      const config = guarded<ReturnType<typeof backupConfig>>(undefined, backupConfig);
      if (config === undefined) {
        return { set: false };
      }
      // Asynchronous: the folder may be on a mount that hangs, and the time limit must be able to cut it off.
      const exists = await stat(config.directory).then(
        () => true,
        () => false,
      );
      const writable = exists && (await access(config.directory, constants.W_OK).then(
        () => true,
        () => false,
      ));
      return { set: true, exists, writable };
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

    // Reads the section and asks Last.fm one question; never writes, and never says the key or a URL.
    lastfm: async () => {
      const client = sources().lastfm();
      if (client === undefined) {
        return { on: false as const };
      }
      if (deps.offline) {
        return { on: true as const, offline: true as const };
      }
      try {
        const { username, playcount } = await client.check();
        return { on: true as const, username: oneLine(username, 40), playcount };
      } catch (error) {
        return { on: true as const, error: kindOf(error) };
      }
    },

    // The token is never in the answer; the user name is the one ListenBrainz gave.
    listenbrainz: async () => {
      const client = sources().listenbrainz();
      if (client === undefined) {
        return { on: false as const };
      }
      if (deps.offline) {
        return { on: true as const, offline: true as const };
      }
      try {
        const { user } = await client.check();
        return { on: true as const, ...(user !== undefined && { user: oneLine(user, 40) }) };
      } catch (error) {
        return { on: true as const, error: kindOf(error) };
      }
    },

    musicbrainz: async () => {
      const client = sources().musicbrainz();
      if (client === undefined) {
        return { on: false as const };
      }
      if (deps.offline) {
        return { on: true as const, offline: true as const };
      }
      try {
        await client.check();
        return { on: true as const };
      } catch (error) {
        return { on: true as const, error: kindOf(error) };
      }
    },

    webFiles: async () => ({
      present: existsSync(join(deps.webDir ?? fileURLToPath(new URL("../web/", import.meta.url)), "index.html")),
    }),
  };
}

