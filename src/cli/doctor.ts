/**
 * `crosstune doctor`'s checks: each a pure function from what a probe found to
 * a result, and `runDoctor`, which asks every probe (guarded, each with a time
 * limit) and never throws. The real probes are elsewhere; this changes nothing.
 */

import type { SourceErrorKind } from "../sources/errors.js";
import { count, shellWord } from "./text.js";

export type CheckStatus = "ok" | "warn" | "fail" | "skip";
export interface CheckResult {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** What to do: present only for `warn` and `fail`. */
  fix?: string;
}
export interface DoctorReport {
  at: string;
  results: CheckResult[];
  failed: number;
  warnings: number;
}

/** Who owns a file or folder, where the platform says: the user running crosstune, or another. */
export type Owner = "you" | "other";

export interface ConfigDirAnswer {
  path: string;
  exists: boolean;
  mode?: number;
  writable: boolean;
  owner?: Owner;
}

export interface FileAnswer {
  name: string;
  /** `partly`: it is read and in use, but its reader skips or reports some entries. */
  state: "ok" | "missing" | "partly" | "unreadable";
  /** Why it cannot be read; for `partly`, the first entry's reason. */
  problem?: string;
  /** For `partly`: how many entries its reader cannot use. */
  skipped?: number;
  /** What moving it aside would cost, as a short phrase. */
  cost?: string;
  mode?: number;
  secret: boolean;
  owner?: Owner;
}

export interface LockAnswer {
  name: string;
  holder?: { pid: number; startedAt: string; host: string };
  alive: boolean | "unknown";
}

export interface AccountAnswer {
  service: string;
  label: string;
  /** `unchecked`: the service gave no answer within its own time limit. */
  status: "connected" | "signed-out" | "needs-client-id" | "expired" | "unreachable" | "unchecked";
  /** False for a saved sign-in reported without being used (offline). */
  verified?: boolean;
  /** A sign-in is saved for this service, whatever its state now. */
  saved: boolean;
  endsAt?: number;
  problem?: string;
  /** The kind of error behind an `unreachable` or `expired` status. */
  problemKind?: string;
}

export type AttentionAnswer = { state: "read"; lines: string[] } | { state: "unreadable" };

export interface DoctorProbes {
  now(): Date;
  platform: NodeJS.Platform;
  nodeVersion: string;
  configDir(): Promise<ConfigDirAnswer>;
  files(): Promise<FileAnswer[]>;
  locks(): Promise<LockAnswer[]>;
  bundle(): Promise<{ cachedAt?: string; fresh: "ok" | "failed" | "skipped"; problem?: string }>;
  accounts(): Promise<AccountAnswer[]>;
  schedule(): Promise<{ scheduled: number; lastPassAt?: string }>;
  /**
   * The standing problems a scheduled pass would raise, one line each (as
   * `jobs digest` lists them); `unreadable` when a file the playlists are kept
   * in cannot be read, so they cannot be gathered.
   */
  attention(): Promise<AttentionAnswer>;
  backupDir(): Promise<{ set: boolean; exists?: boolean; writable?: boolean }>;
  signInPort(): Promise<{ port: number; state: "free" | "in-use" | "ours" | "unknown" }>;
  webFiles(): Promise<{ present: boolean }>;
  lastfm(): Promise<LastfmAnswer>;
  listenbrainz(): Promise<ListenbrainzAnswer>;
  musicbrainz(): Promise<MusicbrainzAnswer>;
  /** Whether the cache folder can be written, what it holds and its limit; none: not checked. */
  cache?(): Promise<{ writable: boolean; sizeBytes: number; maxBytes: number }>;
}

/** Whether ListenBrainz is on and works; `offline` when it is on but not asked. */
export type ListenbrainzAnswer =
  | { on: false }
  | { on: true; offline: true }
  | { on: true; user?: string }
  | { on: true; error: SourceErrorKind };

/** Whether MusicBrainz is on and answers; `offline` when it is on but not asked. */
export type MusicbrainzAnswer =
  | { on: false }
  | { on: true; offline: true }
  | { on: true }
  | { on: true; error: SourceErrorKind };

/** Whether Last.fm is on and works; `offline` when it is on but not asked. */
export type LastfmAnswer =
  | { on: false }
  | { on: true; offline: true }
  | { on: true; username: string; playcount: number }
  | { on: true; error: SourceErrorKind };

export const PROBE_LIMIT_MS = 10_000;
export const ENDS_SOON_DAYS = 14;
export const QUIET_PASS_MS = 24 * 60 * 60 * 1000;
/** A lock a live process has held for longer than this is a warning (a pass takes seconds to minutes). */
export const LONG_HELD_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_NODE = 18;

// ---------------------------------------------------------------------------
// Text

const SECRET_NAME = "(?:token|secret|password|passwd|key|auth|code|signature)";

/** The last segment of a path, after the slashes or backslashes. */
const lastSegment = (path: string): string => path.split(/[\\/]/).pop() ?? "";

/**
 * An error text as one short line with anything that looks like a secret or
 * a private detail hidden: a URL or scheme-less host keeps only its host, an
 * Authorization line, Bearer tokens, the values of token/secret/password/key-
 * like names, an email address's name, an absolute path's folders, and long
 * runs of letters and digits are replaced by "...". Every pattern is bounded,
 * so a hostile text cannot make it slow.
 */
export function oneLine(text: string, max = 160): string {
  const hidden = text
    .replace(/Authorization:[^\r\n]*/gi, "Authorization: ...")
    .replace(/\b([a-z][a-z0-9+.-]{0,15}:\/\/)(?:[^\s/?#"'<>@]{0,200}@)?([^\s/?#"'<>)]{1,253})[^\s"'<>)]*/gi, "$1$2/...")
    .replace(/\bBearer\s+[^\s"',;]{1,2000}/gi, "Bearer ...")
    .replace(
      new RegExp(`(["']?)([\\w.-]{0,64}${SECRET_NAME}[\\w.-]{0,64})\\1(\\s{0,3}[=:]\\s{0,3})("[^"]{0,2000}"|'[^']{0,2000}'|[^\\s&"',;]{1,2000})`, "gi"),
      (_all, quote: string, name: string, sep: string, value: string) => {
        const wrap = value.startsWith('"') ? '"' : value.startsWith("'") ? "'" : "";
        return `${quote}${name}${quote}${sep}${wrap}...${wrap}`;
      },
    )
    .replace(/[A-Za-z0-9._%+-]{1,254}@((?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24})/g, "...@$1")
    .replace(/(?<![\w.:/\\])[A-Za-z]:\\(?:[^\s\\/:*?"<>|]{1,255}\\){0,30}[^\s\\/:*?"<>|]{1,255}/g, (path) => `.../${lastSegment(path)}`)
    .replace(/(?<![\w.:/~-])(?:\/[^\s/'"<>:,;()]{1,255}){2,30}/g, (path) => `.../${lastSegment(path)}`)
    .replace(/(?<![\w.@/-])((?:[a-z0-9-]{1,63}\.){1,5}[a-z]{2,24})\/[^\s]{1,2000}/gi, "$1/...")
    .replace(/[A-Za-z0-9_\-+/=.]{24,}/g, (run) => (/[A-Za-z]/.test(run) && /\d/.test(run) ? "..." : run));
  const line = hidden.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, Math.max(0, max - 3))}...` : line;
}

/** How long, in words: "4 minutes", "3 hours". */
export function span(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) {
    return "less than a minute";
  }
  if (minutes < 60) {
    return count(minutes, "minute");
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? count(hours, "hour") : count(Math.floor(hours / 24), "day");
}

/** How long ago, in words: "4 minutes ago". */
export function ago(ms: number): string {
  return `${span(ms)} ago`;
}

/**
 * A store's error without its own advice ("; fix or remove it"): the doctor's
 * fix says what to do, and never to remove a file.
 */
export function withoutAdvice(text: string): string {
  return text.replace(/;?\s*fix or remove it\.?/gi, "").trim();
}

/** A text a probe gave, as it may stand in a line: one line, its secrets hidden, no store's advice. */
const said = (text: string, max?: number): string => oneLine(withoutAdvice(text), max);

/** A sentence without its closing full stop, to go on with. */
const open = (text: string): string => text.replace(/\.$/, "");

/** A local date as YYYY-MM-DD. */
function dateOf(epochMs: number): string {
  const d = new Date(epochMs);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unsure(id: string, label: string, reason: string): CheckResult {
  return {
    id,
    label,
    status: "warn",
    detail: `Could not check: ${said(reason)}`,
    fix: "Run crosstune doctor again; if it stays, see Troubleshooting.",
  };
}

/** The fix for a folder or file that belongs to another user. */
function chownFix(folder: string | undefined): string {
  return `It belongs to another user (was crosstune run with sudo?): sudo chown -R "$(id -un)" ${folder === undefined ? "<the config folder>" : shellWord(folder)}`;
}

const BUNDLE_FIX = "Qobuz may have changed its web player; managed playlists on Qobuz stop until crosstune is updated.";

// ---------------------------------------------------------------------------
// The checks

export function checkNode(version: string): CheckResult {
  const major = Number(/^v?(\d+)\./.exec(version)?.[1]);
  if (!Number.isFinite(major)) {
    return unsure("node", "Node", `the version ${version} is not one it knows`);
  }
  if (major < MIN_NODE) {
    return { id: "node", label: "Node", status: "fail", detail: `Node ${version} is too old; crosstune needs ${MIN_NODE} or newer.`, fix: `Install Node ${MIN_NODE} or newer.` };
  }
  return { id: "node", label: "Node", status: "ok", detail: `Node ${version}.` };
}

/** True when a mode lets the group or others in; false when unknown or on Windows. */
function opensToOthers(mode: number | undefined, platform: NodeJS.Platform): boolean {
  return platform !== "win32" && mode !== undefined && (mode & 0o077) !== 0;
}

export function checkConfigDir(answer: ConfigDirAnswer, platform: NodeJS.Platform): CheckResult {
  const id = "config-dir";
  const label = "Config folder";
  if (answer.mode !== undefined && (!Number.isInteger(answer.mode) || answer.mode < 0)) {
    return unsure(id, label, "the folder's permissions are not ones it knows");
  }
  if (!answer.exists) {
    return { id, label, status: "warn", detail: `${answer.path} does not exist yet, so nothing is set up.`, fix: "Run crosstune login to begin." };
  }
  // A folder of another user's (crosstune once run with sudo) is given back, not chmod-ed.
  const fixed = (fix: string): string => (answer.owner === "other" ? chownFix(answer.path) : fix);
  // Every path in a command is one shell word, whatever characters it holds.
  const chmod = `chmod 700 ${shellWord(answer.path)}`;
  if (!answer.writable) {
    return { id, label, status: "fail", detail: `${answer.path} cannot be written to.`, fix: fixed(`Make it writable by you, for example ${chmod}.`) };
  }
  if (platform === "win32") {
    return { id, label, status: "ok", detail: `${answer.path} exists and can be written.` };
  }
  if (answer.mode === undefined) {
    return { id, label, status: "warn", detail: `Could not check who can read ${answer.path}.`, fix: fixed(chmod) };
  }
  if (opensToOthers(answer.mode, platform)) {
    return { id, label, status: "warn", detail: `${answer.path} can be read by other people on this computer.`, fix: fixed(chmod) };
  }
  return { id, label, status: "ok", detail: `${answer.path} exists and is yours alone.` };
}

/** `folder`: the config folder's path, for the fix of a file that belongs to another user. */
export function checkFiles(answers: FileAnswer[], platform: NodeJS.Platform, folder?: string): CheckResult[] {
  const label = "Kept files";
  const bad: CheckResult[] = [];
  for (const file of answers) {
    if (file.state === "unreadable") {
      bad.push({
        id: `file-${file.name}`,
        label,
        status: "fail",
        detail: `${file.name} cannot be read${file.problem !== undefined ? `: ${said(file.problem)}` : "."}`,
        fix:
          file.owner === "other"
            ? chownFix(folder)
            : `Fix ${file.name} by hand, or move it aside${file.cost !== undefined ? `: ${oneLine(file.cost)}` : ""}.`,
      });
    } else if (file.state === "partly") {
      const entries = file.skipped !== undefined ? count(file.skipped, "entry", "entries") : "entries";
      bad.push({
        id: `file-${file.name}`,
        label,
        status: "warn",
        detail: `${file.name} has ${entries} crosstune cannot use and skips${file.problem !== undefined ? `: ${open(said(file.problem))}` : ""}.`,
        fix: `Correct them by hand in ${file.name}; everything else in it is in use.`,
      });
    } else if (file.state === "ok" && file.secret && opensToOthers(file.mode, platform)) {
      bad.push({
        id: `file-${file.name}`,
        label,
        status: "warn",
        detail: `${file.name} holds secrets and can be read by other people on this computer.`,
        fix: `chmod 600 ${shellWord(file.name)} in the config folder.`,
      });
    }
  }
  if (bad.length > 0) {
    return bad;
  }
  const read = answers.filter((file) => file.state === "ok").length;
  return [{ id: "files", label, status: "ok", detail: read === 0 ? "No file is kept yet." : `${count(read, "file")} read without trouble.` }];
}

export function checkLocks(answers: LockAnswer[], now: Date): CheckResult[] {
  if (answers.length === 0) {
    return [{ id: "locks", label: "Locks", status: "ok", detail: "No lock is held." }];
  }
  return answers.map(({ name, holder, alive }): CheckResult => {
    const id = `lock-${name}`;
    const label = "Locks";
    if (holder === undefined) {
      return { id, label, status: "warn", detail: `${name} could not be read; crosstune replaces it by itself when it is stale.`, fix: "If it stays, move it aside; nothing is lost." };
    }
    if (alive === "unknown") {
      // The other computer is not named: a host name is a private detail.
      return { id, label, status: "ok", detail: `${name} is held on another computer.` };
    }
    if (!alive) {
      return { id, label, status: "warn", detail: `${name} was left by a process that has stopped (process ${holder.pid}).`, fix: "Nothing to do: crosstune takes it over by itself." };
    }
    const stuck = "If crosstune serve or run-due is stuck, stop it; the lock is released by itself.";
    const held = now.getTime() - Date.parse(holder.startedAt);
    if (!Number.isFinite(held) || held < 0) {
      return { id, label, status: "warn", detail: `Could not tell how long ${name} has been held (process ${holder.pid}).`, fix: stuck };
    }
    if (held > LONG_HELD_MS) {
      return { id, label, status: "warn", detail: `${name} has been held by process ${holder.pid} for ${span(held)}.`, fix: stuck };
    }
    return { id, label, status: "ok", detail: `${name} is held by a running process (process ${holder.pid}).` };
  });
}

export function checkBundle(
  answer: { cachedAt?: string; fresh: "ok" | "failed" | "skipped"; problem?: string },
  now: Date,
  qobuzUsed: boolean,
): CheckResult {
  const id = "bundle";
  const label = "Qobuz web player";
  const cached = Date.parse(answer.cachedAt ?? "");
  const age = Number.isFinite(cached) && cached <= now.getTime() ? `, saved ${ago(now.getTime() - cached)}` : "";
  switch (answer.fresh) {
    case "ok":
      // A read of the page and its bundle; not proof that Qobuz accepts its secrets.
      return { id, label, status: "ok", detail: `Qobuz's web player could be read${age === "" ? "" : ` (cached ${age.slice(", saved ".length)})`}.` };
    case "skipped":
      return { id, label, status: "skip", detail: `Not read afresh${age}.` };
    case "failed":
      if (!qobuzUsed) {
        return { id, label, status: "skip", detail: "It could not be read, but no Qobuz account is in use." };
      }
      return {
        id,
        label,
        status: "fail",
        detail: `It could not be read${answer.problem !== undefined ? `: ${said(answer.problem)}` : "."}`,
        fix: BUNDLE_FIX,
      };
    default:
      return unsure(id, label, "the answer is not one it knows");
  }
}

type AccountLike = Omit<AccountAnswer, "status"> & { status: string };

export function checkAccounts(answers: AccountLike[], now: Date, endsSoonDays: number = ENDS_SOON_DAYS): CheckResult[] {
  const results = answers.map((account): CheckResult => {
    const result = checkAccount(account, now, endsSoonDays);
    // A sign-in that was only found saved (offline) is not said to work; only
    // its known end, near or past, is told as it is online.
    return account.status === "connected" && account.verified === false && result.status === "ok"
      ? { id: result.id, label: result.label, status: "skip", detail: "A sign-in is saved; not checked offline." }
      : result;
  });
  return withNoneConnected(answers, results);
}

function checkAccount(account: AccountLike, now: Date, endsSoonDays: number): CheckResult {
  const id = `account-${account.service}`;
  const { label, service } = account;
  switch (account.status) {
    case "connected": {
      if (account.endsAt === undefined) {
        return { id, label, status: "ok", detail: "Connected." };
      }
      if (account.endsAt <= now.getTime()) {
        return {
          id,
          label,
          status: "warn",
          detail: `${label}'s sign-in was due to end on ${dateOf(account.endsAt)}; sign in again.`,
          fix: `Run crosstune login ${service}.`,
        };
      }
      const soon = account.endsAt - now.getTime() < endsSoonDays * DAY_MS;
      return soon
        ? { id, label, status: "warn", detail: `Connected, but the sign-in ends on ${dateOf(account.endsAt)}.`, fix: `Run crosstune login ${service}.` }
        : { id, label, status: "ok", detail: `Connected; the sign-in ends on ${dateOf(account.endsAt)}.` };
    }
    case "expired":
      return { id, label, status: "fail", detail: "The sign-in has run out.", fix: `Run crosstune login ${service}.` };
    case "unreachable":
      return { id, label, status: "fail", ...unreachable(account) };
    case "unchecked":
      return unsure(id, label, account.problem ?? "no answer in time");
    case "signed-out":
    case "needs-client-id":
      return { id, label, status: "skip", detail: "Not set up." };
    default:
      return unsure(id, label, `the status ${oneLine(String(account.status), 40)} is not one it knows`);
  }
}

/** What an unreachable service's line says, by the kind of error behind it. */
function unreachable(account: AccountLike): { detail: string; fix: string } {
  switch (account.problemKind) {
    case "bundle-extraction":
      return { detail: "Qobuz's web player could not be read, so the sign-in could not be checked.", fix: BUNDLE_FIX };
    case "network":
    case "timeout":
      return { detail: "It could not be reached.", fix: "Check your connection, then run crosstune doctor again." };
    default:
      return {
        detail: `It answered with a problem${account.problem !== undefined ? `: ${open(said(account.problem))}` : ""}.`,
        fix: "Try again later; if it stays, see Troubleshooting in the README.",
      };
  }
}

/** One line more when no service is connected and none has a sign-in saved. */
function withNoneConnected(answers: AccountLike[], results: CheckResult[]): CheckResult[] {
  if (!answers.some((account) => account.status === "connected" || account.saved)) {
    results.unshift({
      id: "accounts",
      label: "Music services",
      status: "warn",
      detail: "No music service is connected.",
      fix: "Run crosstune login.",
    });
  }
  return results;
}

export function checkSchedule(answer: { scheduled: number; lastPassAt?: string }, now: Date): CheckResult {
  const id = "schedule";
  const label = "Scheduled passes";
  if (answer.scheduled === 0) {
    return { id, label, status: "skip", detail: "Nothing is scheduled." };
  }
  const fix = "Keep crosstune serve running, or set up cron with crosstune schedule print.";
  const last = Date.parse(answer.lastPassAt ?? "");
  if (!Number.isFinite(last)) {
    return { id, label, status: "warn", detail: "No scheduled pass has been seen yet.", fix };
  }
  const age = now.getTime() - last;
  if (age < 0) {
    return unsure(id, label, "the last pass is dated in the future; the clock may have been set back");
  }
  if (age > QUIET_PASS_MS) {
    return { id, label, status: "warn", detail: `The last scheduled pass ran ${ago(age)}.`, fix };
  }
  return { id, label, status: "ok", detail: `The last scheduled pass ran ${ago(age)}.` };
}

export function checkPlaylists(answer: AttentionAnswer): CheckResult {
  const id = "playlists";
  const label = "Playlists";
  if (answer.state !== "read") {
    return {
      id,
      label,
      status: "warn",
      detail: "Could not check your playlists: a file they are kept in cannot be read.",
      fix: "See the Kept files line above; if none is shown, run crosstune jobs list, and open the Jobs page for the linked playlists, to see which.",
    };
  }
  const { lines } = answer;
  const [first] = lines;
  if (first === undefined) {
    return { id, label, status: "ok", detail: "Nothing needs attention." };
  }
  const line = said(first);
  const more = lines.length - 1;
  const ends = line.endsWith(".") ? "." : "";
  return {
    id,
    label,
    status: "warn",
    detail: more === 0 ? line : `${open(line)} (and ${more} more)${ends}`,
    fix: "Run crosstune jobs digest, or open the Jobs page.",
  };
}

/** How full the cache is; a cache that cannot be written only makes crosstune slower. */
export function checkCache(answer: { writable: boolean; sizeBytes: number; maxBytes: number }): CheckResult {
  const id = "cache";
  const label = "Cache";
  if (!answer.writable) {
    return {
      id,
      label,
      status: "warn",
      detail: "The cache folder cannot be written, so every read goes to the services.",
      fix: "Make the cache folder writable by you (it is safe to delete).",
    };
  }
  const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;
  return { id, label, status: "ok", detail: `${megabytes(answer.sizeBytes)} of ${megabytes(answer.maxBytes)} kept.` };
}

export function checkBackupDir(answer: { set: boolean; exists?: boolean; writable?: boolean }): CheckResult {
  const id = "backup-dir";
  const label = "Backup folder";
  if (!answer.set) {
    return { id, label, status: "skip", detail: "No scheduled backup is set up." };
  }
  if (answer.exists === undefined) {
    return unsure(id, label, "it was not told whether the folder exists");
  }
  if (!answer.exists) {
    return {
      id,
      label,
      status: "fail",
      detail: "The backup folder does not exist.",
      fix: "If it is on a disk that is not connected, connect it; otherwise create it, or choose another folder in Settings.",
    };
  }
  if (answer.writable !== true) {
    return { id, label, status: "fail", detail: "The backup folder cannot be written to.", fix: "Make it writable by you, or choose another with crosstune backup set." };
  }
  return { id, label, status: "ok", detail: "The backup folder exists and can be written." };
}

export function checkPort(answer: { port: number; state: "free" | "in-use" | "ours" | "unknown" }): CheckResult {
  const id = "port";
  const label = "Sign-in port";
  switch (answer.state) {
    case "free":
      return { id, label, status: "ok", detail: `Port ${answer.port} is free for a sign-in to come back to.` };
    case "ours":
      return { id, label, status: "ok", detail: `Port ${answer.port} is crosstune's own.` };
    case "in-use":
      return {
        id,
        label,
        status: "warn",
        detail: `Port ${answer.port} is in use: by crosstune itself if a sign-in is under way, or by another program.`,
        fix: "A sign-in will ask you to paste the address it ends on; or stop the other program.",
      };
    default:
      return { id, label, status: "warn", detail: `Could not tell whether port ${answer.port} is free.`, fix: "A sign-in will ask you to paste the address if it is not." };
  }
}

export function checkLastfmConnection(answer: LastfmAnswer): CheckResult {
  const id = "lastfm";
  const label = "Last.fm";
  if (!answer.on) {
    return { id, label, status: "skip", detail: "Not turned on." };
  }
  if ("offline" in answer) {
    return { id, label, status: "skip", detail: "Turned on; not checked offline." };
  }
  if ("username" in answer) {
    return { id, label, status: "ok", detail: `Signed in as ${answer.username}, ${answer.playcount} plays.` };
  }
  switch (answer.error) {
    case "bad-credentials":
    case "no-user":
      return { id, label, status: "fail", detail: answer.error === "bad-credentials" ? "Last.fm refused the API key." : "Last.fm does not know this user.", fix: "Check the username and API key in Settings." };
    case "pro-required":
      return { id, label, status: "fail", detail: "Last.fm answers this API key only if the account that owns it has Last.fm Pro.", fix: "Subscribe to Last.fm Pro on the account that made the API key, or turn Last.fm off in Settings." };
    case "rate-limited":
      return { id, label, status: "warn", detail: "Last.fm asked us to slow down.", fix: "Run crosstune doctor again in a minute." };
    default:
      return { id, label, status: "warn", detail: "Last.fm is not answering just now.", fix: "Run crosstune doctor again later." };
  }
}

export function checkListenbrainzConnection(answer: ListenbrainzAnswer): CheckResult {
  const id = "listenbrainz";
  const label = "ListenBrainz";
  if (!answer.on) {
    return { id, label, status: "skip", detail: "Not turned on." };
  }
  if ("offline" in answer) {
    return { id, label, status: "skip", detail: "Turned on; not checked offline." };
  }
  if ("error" in answer) {
    switch (answer.error) {
      case "bad-credentials":
        return {
          id,
          label,
          status: "fail",
          detail: "ListenBrainz refused the token.",
          fix: "Paste a new token from listenbrainz.org/settings: crosstune settings listenbrainz <token>",
        };
      case "rate-limited":
        return { id, label, status: "warn", detail: "ListenBrainz asked us to slow down.", fix: "Run crosstune doctor again in a minute." };
      default:
        return { id, label, status: "warn", detail: "ListenBrainz is not answering just now.", fix: "Run crosstune doctor again later." };
    }
  }
  return { id, label, status: "ok", detail: answer.user !== undefined ? `Signed in as ${answer.user}.` : "Answering, without a token." };
}

export function checkMusicbrainzConnection(answer: MusicbrainzAnswer): CheckResult {
  const id = "musicbrainz";
  const label = "MusicBrainz";
  if (!answer.on) {
    return { id, label, status: "skip", detail: "Not turned on." };
  }
  if ("offline" in answer) {
    return { id, label, status: "skip", detail: "Turned on; not checked offline." };
  }
  if ("error" in answer) {
    return answer.error === "rate-limited"
      ? { id, label, status: "warn", detail: "MusicBrainz asked us to slow down.", fix: "Run crosstune doctor again in a minute." }
      : { id, label, status: "warn", detail: "MusicBrainz is not answering just now.", fix: "Run crosstune doctor again later." };
  }
  return { id, label, status: "ok", detail: "Answering." };
}

export function checkWebFiles(answer: { present: boolean }): CheckResult {
  const id = "web-files";
  const label = "Web page files";
  return answer.present
    ? { id, label, status: "ok", detail: "The web page's files are there." }
    : { id, label, status: "fail", detail: "The web page's files are missing.", fix: "Run npm run build, or reinstall crosstune." };
}

// ---------------------------------------------------------------------------
// Running them

type Settled<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Ask a probe, guarded: a throw, or no answer within `limitMs`, is a reason. The timer never outlives the call. */
async function ask<T>(probe: () => Promise<T>, limitMs: number): Promise<Settled<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${count(Math.max(1, Math.ceil(limitMs / 1000)), "second")}`)), limitMs);
    });
    return { ok: true, value: await Promise.race([Promise.resolve().then(probe), limit]) };
  } catch (error) {
    return { ok: false, reason: messageOf(error) };
  } finally {
    clearTimeout(timer);
  }
}

/** Run a check over a settled answer; a probe's failure, or a check that throws, is "could not check". */
function judge<T>(id: string, label: string, answer: Settled<T>, check: (value: T) => CheckResult[]): CheckResult[] {
  if (!answer.ok) {
    return [unsure(id, label, answer.reason)];
  }
  try {
    return check(answer.value);
  } catch (error) {
    return [unsure(id, label, messageOf(error))];
  }
}

export async function runDoctor(probes: DoctorProbes, options: { limitMs?: number; endsSoonDays?: number } = {}): Promise<DoctorReport> {
  const limit = options.limitMs ?? PROBE_LIMIT_MS;
  const [configDir, files, locks, bundle, accounts, schedule, attention, backupDir, port, webFiles, lastfm, listenbrainz, musicbrainz] = await Promise.all([
    ask(() => probes.configDir(), limit),
    ask(() => probes.files(), limit),
    ask(() => probes.locks(), limit),
    ask(() => probes.bundle(), limit),
    ask(() => probes.accounts(), limit),
    ask(() => probes.schedule(), limit),
    ask(() => probes.attention(), limit),
    ask(() => probes.backupDir(), limit),
    ask(() => probes.signInPort(), limit),
    ask(() => probes.webFiles(), limit),
    ask(() => probes.lastfm(), limit),
    ask(() => probes.listenbrainz(), limit),
    ask(() => probes.musicbrainz(), limit),
  ]);
  const cache = probes.cache === undefined ? undefined : await ask(() => probes.cache!(), limit);
  const now = probes.now();
  // Qobuz is in use unless it is plainly not set up (or the accounts could not be asked).
  const qobuzUsed =
    !accounts.ok || accounts.value.some((a) => a.service === "qobuz" && a.status !== "signed-out" && a.status !== "needs-client-id");
  const folder = configDir.ok ? configDir.value.path : undefined;
  const results = [
    ...judge("node", "Node", { ok: true, value: probes.nodeVersion }, (v) => [checkNode(v)]),
    ...judge("config-dir", "Config folder", configDir, (v) => [checkConfigDir(v, probes.platform)]),
    ...judge("files", "Kept files", files, (v) => checkFiles(v, probes.platform, folder)),
    ...judge("locks", "Locks", locks, (v) => checkLocks(v, now)),
    ...judge("bundle", "Qobuz web player", bundle, (v) => [checkBundle(v, now, qobuzUsed)]),
    ...judge("accounts", "Music services", accounts, (v) => checkAccounts(v, now, options.endsSoonDays)),
    ...judge("schedule", "Scheduled passes", schedule, (v) => [checkSchedule(v, now)]),
    ...judge("playlists", "Playlists", attention, (v) => [checkPlaylists(v)]),
    ...judge("backup-dir", "Backup folder", backupDir, (v) => [checkBackupDir(v)]),
    ...judge("port", "Sign-in port", port, (v) => [checkPort(v)]),
    ...judge("web-files", "Web page files", webFiles, (v) => [checkWebFiles(v)]),
    ...judge("lastfm", "Last.fm", lastfm, (v) => [checkLastfmConnection(v)]),
    ...judge("listenbrainz", "ListenBrainz", listenbrainz, (v) => [checkListenbrainzConnection(v)]),
    ...judge("musicbrainz", "MusicBrainz", musicbrainz, (v) => [checkMusicbrainzConnection(v)]),
    ...(cache === undefined ? [] : judge("cache", "Cache", cache, (v) => [checkCache(v)])),
  ];
  return {
    at: now.toISOString(),
    results,
    failed: results.filter((r) => r.status === "fail").length,
    warnings: results.filter((r) => r.status === "warn").length,
  };
}

export function formatDoctor(report: DoctorReport): string {
  const lines: string[] = [];
  for (const result of report.results) {
    lines.push(`${result.status.padEnd(4)}  ${result.label}: ${result.detail}`);
    if (result.fix !== undefined) {
      lines.push(`      ${result.fix}`);
    }
  }
  const counts = [
    ...(report.failed > 0 ? [count(report.failed, "problem")] : []),
    ...(report.warnings > 0 ? [count(report.warnings, "warning")] : []),
  ];
  lines.push("", counts.length === 0 ? "All good." : `${counts.join(", ")}.`);
  return lines.join("\n");
}
