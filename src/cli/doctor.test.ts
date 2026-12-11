import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ago,
  checkAccounts,
  checkBackupDir,
  checkCache,
  checkBundle,
  checkConfigDir,
  checkFiles,
  checkLocks,
  checkNode,
  checkPlaylists,
  checkPort,
  checkSchedule,
  checkWebFiles,
  checkLastfmConnection,
  checkListenbrainzConnection,
  checkMusicbrainzConnection,
  formatDoctor,
  oneLine,
  runDoctor,
  withoutAdvice,
  type CheckResult,
  type DoctorProbes,
} from "./doctor.js";

/** Words as a POSIX shell splits them (single quotes, double quotes, backslash), without expansion. */
function shellSplit(line: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]!;
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      word = (word ?? "") + line.slice(i + 1, end);
      i = end;
    } else if (c === "\\") {
      word = (word ?? "") + line[i + 1];
      i += 1;
    } else if (/\s/.test(c)) {
      if (word !== undefined) {
        words.push(word);
      }
      word = undefined;
    } else {
      word = (word ?? "") + c;
    }
  }
  if (word !== undefined) {
    words.push(word);
  }
  return words;
}

const NOW = new Date("2026-11-27T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const statusOf = (results: CheckResult[]) => results.map((r) => r.status);

afterEach(() => {
  vi.useRealTimers();
});

describe("checkNode", () => {
  it.each([
    ["22.4.0", "ok"],
    ["v18.0.0", "ok"],
    ["16.20.2", "fail"],
    ["nonsense", "warn"],
  ])("%s is %s", (version, status) => {
    const result = checkNode(version);
    expect(result.status).toBe(status);
    expect(result.label).toBe("Node");
    expect(result.fix !== undefined).toBe(status !== "ok");
  });
});

describe("checkConfigDir", () => {
  const base = { path: "/home/x/.config/crosstune", exists: true, mode: 0o700, writable: true };
  it.each([
    ["fine", base, "linux", "ok"],
    ["missing", { ...base, exists: false, mode: undefined }, "linux", "warn"],
    ["not writable", { ...base, writable: false }, "linux", "fail"],
    ["readable by group", { ...base, mode: 0o750 }, "linux", "warn"],
    ["readable by others, on Windows", { ...base, mode: 0o777 }, "win32", "ok"],
    ["no mode known, on Windows", { ...base, mode: undefined }, "win32", "ok"],
    ["no mode known, elsewhere", { ...base, mode: undefined }, "linux", "warn"],
    ["a negative mode", { ...base, mode: -1 }, "linux", "warn"],
    ["not writable, another user's", { ...base, writable: false, owner: "other" }, "linux", "fail"],
    ["not writable, yours", { ...base, writable: false, owner: "you" }, "linux", "fail"],
    ["readable by others, yours", { ...base, mode: 0o755, owner: "you" }, "linux", "warn"],
    ["yours alone", { ...base, owner: "you" }, "linux", "ok"],
  ] as const)("%s is %s", (_name, answer, platform, status) => {
    expect(checkConfigDir(answer, platform).status).toBe(status);
  });
  it("a folder that belongs to another user is given back with chown; one of yours with chmod", () => {
    expect(checkConfigDir({ ...base, writable: false, owner: "other" }, "linux").fix).toBe(
      'It belongs to another user (was crosstune run with sudo?): sudo chown -R "$(id -un)" \'/home/x/.config/crosstune\'',
    );
    expect(checkConfigDir({ ...base, writable: false, owner: "you" }, "linux").fix).toBe(
      "Make it writable by you, for example chmod 700 '/home/x/.config/crosstune'.",
    );
    expect(checkConfigDir({ ...base, mode: 0o755, owner: "you" }, "linux").fix).toBe("chmod 700 '/home/x/.config/crosstune'");
  });
  it("tells what to run when too open, and what to do when missing", () => {
    expect(checkConfigDir({ ...base, mode: 0o755 }, "linux").fix).toBe("chmod 700 '/home/x/.config/crosstune'");
    expect(checkConfigDir({ ...base, exists: false }, "linux").fix).toContain("crosstune login");
  });
  it("quotes a path with a space, a quote and a $ as one shell word in every command it prints", () => {
    const odd = "/mnt/shared /home/x's $HOME/crosstune";
    const word = "'/mnt/shared /home/x'\\''s $HOME/crosstune'";
    expect(checkConfigDir({ ...base, path: odd, writable: false, owner: "other" }, "linux").fix).toBe(
      `It belongs to another user (was crosstune run with sudo?): sudo chown -R "$(id -un)" ${word}`,
    );
    expect(checkConfigDir({ ...base, path: odd, writable: false, owner: "you" }, "linux").fix).toBe(`Make it writable by you, for example chmod 700 ${word}.`);
    expect(checkConfigDir({ ...base, path: odd, mode: 0o755 }, "linux").fix).toBe(`chmod 700 ${word}`);
    expect(checkConfigDir({ ...base, path: odd, mode: undefined }, "linux").fix).toBe(`chmod 700 ${word}`);
    expect(checkFiles([{ name: "x.json", state: "unreadable", owner: "other", secret: false }], "linux", odd)[0]?.fix).toBe(
      `It belongs to another user (was crosstune run with sudo?): sudo chown -R "$(id -un)" ${word}`,
    );
    // Split as a POSIX shell splits it, the path is one argument.
    expect(shellSplit(`chmod 700 ${word}`)).toEqual(["chmod", "700", odd]);
  });
  it("without a known mode, says it could not tell who can read, and gives the chmod", () => {
    const result = checkConfigDir({ ...base, mode: undefined }, "linux");
    expect(result.detail).toBe("Could not check who can read /home/x/.config/crosstune.");
    expect(result.fix).toBe("chmod 700 '/home/x/.config/crosstune'");
  });
  it("on Windows does not claim the folder is yours alone", () => {
    const result = checkConfigDir({ ...base, mode: undefined }, "win32");
    expect(result.detail).not.toContain("alone");
    expect(result.detail).toContain("can be written");
  });
  it("a negative mode says it could not check", () => {
    expect(checkConfigDir({ ...base, mode: -1 }, "linux").detail).toMatch(/^Could not check: /);
  });
});

describe("checkFiles", () => {
  const f = (name: string, state: "ok" | "missing" | "partly" | "unreadable", extra: object = {}) => ({ name, state, secret: false, ...extra });
  it("is one ok line when every file is ok or missing", () => {
    const results = checkFiles([f("jobs.json", "ok"), f("links.json", "missing"), f("tokens.json", "ok", { secret: true, mode: 0o600 })], "linux");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: "ok", label: "Kept files" });
    expect(results[0]?.detail).toContain("2");
  });
  it("with no file at all says none is kept yet", () => {
    expect(checkFiles([], "linux")).toEqual([{ id: "files", label: "Kept files", status: "ok", detail: "No file is kept yet." }]);
    expect(checkFiles([f("jobs.json", "missing")], "linux")[0]?.detail).toBe("No file is kept yet.");
  });
  it.each([
    ["ok", {}, "ok"],
    ["missing", {}, "ok"],
    ["partly", { problem: "job abc: no name", skipped: 2 }, "warn"],
    ["unreadable", { problem: "not valid JSON" }, "fail"],
    ["unreadable", { problem: "cannot be read (EACCES)", owner: "other" }, "fail"],
    ["unreadable", { problem: "cannot be read (EACCES)", owner: "you" }, "fail"],
  ] as const)("a file %s (%j)", (state, extra, status) => {
    const results = checkFiles([f("jobs.json", state, extra)], "linux", "/c");
    expect(statusOf(results)).toEqual([status]);
    expect(results[0]?.fix !== undefined).toBe(status !== "ok");
  });
  it("has one line a bad file and no summary ok", () => {
    const results = checkFiles(
      [
        f("jobs.json", "unreadable", { problem: "Unexpected token\nin JSON", cost: "every managed playlist's definition is lost" }),
        f("tokens.json", "ok", { secret: true, mode: 0o644 }),
        f("links.json", "ok"),
      ],
      "linux",
    );
    expect(statusOf(results)).toEqual(["fail", "warn"]);
    expect(results[0]?.detail).toContain("jobs.json");
    expect(results[0]?.detail).not.toContain("\n");
    expect(results[0]?.fix).toBe("Fix jobs.json by hand, or move it aside: every managed playlist's definition is lost.");
    expect(results[1]?.fix).toBe("chmod 600 'tokens.json' in the config folder.");
    expect(results[1]?.detail).toContain("tokens.json");
  });
  it("never advises removing a file", () => {
    const results = checkFiles(
      [f("jobs.json", "unreadable", { problem: "x" }), f("links.json", "partly", { problem: "y", skipped: 1 }), f("a.json", "unreadable", { problem: "z", owner: "other" })],
      "linux",
      "/c",
    );
    for (const result of results) {
      expect(result.fix).not.toMatch(/remove|delete/i);
    }
  });
  it("a file read only in part is a warning saying how many entries are skipped and the first reason", () => {
    const [result] = checkFiles([f("jobs.json", "partly", { problem: "job 0000abcd: the name is missing.", skipped: 2 })], "linux");
    expect(result).toEqual({
      id: "file-jobs.json",
      label: "Kept files",
      status: "warn",
      detail: "jobs.json has 2 entries crosstune cannot use and skips: job 0000abcd: the name is missing.",
      fix: "Correct them by hand in jobs.json; everything else in it is in use.",
    });
    expect(checkFiles([f("links.json", "partly", { problem: "bad\nlink", skipped: 1 })], "linux")[0]?.detail).toBe(
      "links.json has 1 entry crosstune cannot use and skips: bad link.",
    );
  });
  it("a file of another user's, that cannot be opened, is given back with chown", () => {
    const [result] = checkFiles([f("jobs.json", "unreadable", { problem: "cannot be read (EACCES)", owner: "other" })], "linux", "/home/x/.config/crosstune");
    expect(result?.fix).toBe('It belongs to another user (was crosstune run with sudo?): sudo chown -R "$(id -un)" \'/home/x/.config/crosstune\'');
  });
  it("without a cost, still says to fix it by hand or move it aside", () => {
    expect(checkFiles([f("x.json", "unreadable", { problem: "p" })], "linux")[0]?.fix).toBe("Fix x.json by hand, or move it aside.");
  });
  it("does not warn of the mode on Windows, on an unknown mode or on a file that is not secret", () => {
    expect(statusOf(checkFiles([f("t", "ok", { secret: true, mode: 0o666 })], "win32"))).toEqual(["ok"]);
    expect(statusOf(checkFiles([f("t", "ok", { secret: true })], "linux"))).toEqual(["ok"]);
    expect(statusOf(checkFiles([f("t", "ok", { secret: false, mode: 0o666 })], "linux"))).toEqual(["ok"]);
  });
  it("a mode with only owner bits is fine, group or world bits are not", () => {
    expect(statusOf(checkFiles([f("t", "ok", { secret: true, mode: 0o600 })], "linux"))).toEqual(["ok"]);
    expect(statusOf(checkFiles([f("t", "ok", { secret: true, mode: 0o604 })], "linux"))).toEqual(["warn"]);
    expect(statusOf(checkFiles([f("t", "ok", { secret: true, mode: 0o640 })], "linux"))).toEqual(["warn"]);
  });
});

describe("checkLocks", () => {
  const holder = { pid: 4242, startedAt: "2026-11-27T11:30:00.000Z", host: "box" };
  const since = (ms: number) => ({ ...holder, startedAt: new Date(NOW.getTime() - ms).toISOString() });
  it("is one ok line with no locks", () => {
    expect(statusOf(checkLocks([], NOW))).toEqual(["ok"]);
  });
  it.each([
    ["alive, for half an hour", holder, true, "ok", "4242"],
    ["alive, for 59 minutes", since(59 * 60_000), true, "ok", "4242"],
    ["alive, for 61 minutes", since(61 * 60_000), true, "warn", "4242"],
    ["alive, for 3 hours", since(3 * 3_600_000), true, "warn", "for 3 hours"],
    ["alive, started at an unreadable time", { ...holder, startedAt: "junk" }, true, "warn", "Could not tell how long jobs.lock has been held (process 4242)."],
    ["alive, started in the future", since(-3_600_000), true, "warn", "Could not tell how long jobs.lock has been held (process 4242)."],
    ["stopped", holder, false, "warn", "4242"],
    ["stopped, for 3 hours", since(3 * 3_600_000), false, "warn", "has stopped"],
    ["on another computer", holder, "unknown", "ok", "held on another computer"],
    ["on another computer, for 3 hours", since(3 * 3_600_000), "unknown", "ok", "held on another computer"],
  ] as const)("a holder %s", (_name, who, alive, status, text) => {
    const [result] = checkLocks([{ name: "jobs.lock", holder: who, alive }], NOW);
    expect(result?.status).toBe(status);
    expect(result?.detail).toContain(text);
    expect(result?.fix !== undefined).toBe(status === "warn");
  });
  it.each([true, false, "unknown"] as const)("a lock with no readable holder (alive=%s) is a warn", (alive) => {
    const [result] = checkLocks([{ name: "jobs.lock", alive }], NOW);
    expect(result?.status).toBe("warn");
    expect(result?.detail).toBe("jobs.lock could not be read; crosstune replaces it by itself when it is stale.");
    expect(result?.fix).toBe("If it stays, move it aside; nothing is lost.");
  });
  it("does not name the other computer", () => {
    const [result] = checkLocks([{ name: "jobs.lock", holder, alive: "unknown" }], NOW);
    expect(result).toEqual({ id: "lock-jobs.lock", label: "Locks", status: "ok", detail: "jobs.lock is held on another computer." });
  });
  it("a lock whose start cannot be told has the long-held lock's fix", () => {
    const [result] = checkLocks([{ name: "jobs.lock", holder: { ...holder, startedAt: "junk" }, alive: true }], NOW);
    expect(result).toEqual({
      id: "lock-jobs.lock",
      label: "Locks",
      status: "warn",
      detail: "Could not tell how long jobs.lock has been held (process 4242).",
      fix: "If crosstune serve or run-due is stuck, stop it; the lock is released by itself.",
    });
  });
  it("a lock held by a live process for over an hour says how long, and what to do", () => {
    const [result] = checkLocks([{ name: "jobs.lock", holder: since(2 * 3_600_000 + 60_000), alive: true }], NOW);
    expect(result).toEqual({
      id: "lock-jobs.lock",
      label: "Locks",
      status: "warn",
      detail: "jobs.lock has been held by process 4242 for 2 hours.",
      fix: "If crosstune serve or run-due is stuck, stop it; the lock is released by itself.",
    });
  });
});

describe("checkBundle", () => {
  it.each([
    [{ fresh: "ok", cachedAt: "2026-09-01T00:00:00.000Z" }, true, "ok"],
    [{ fresh: "ok" }, true, "ok"],
    [{ fresh: "failed", problem: "HTTP 500" }, true, "fail"],
    [{ fresh: "failed", problem: "HTTP 500" }, false, "skip"],
    [{ fresh: "skipped", cachedAt: "2026-11-26T00:00:00.000Z" }, true, "skip"],
  ] as const)("%j with qobuz used=%s is %s", (answer, used, status) => {
    const result = checkBundle(answer, NOW, used);
    expect(result.status).toBe(status);
    expect(result.label).toBe("Qobuz web player");
    expect(result.fix !== undefined).toBe(status === "fail");
  });
  it("says only what a fresh read proves: the web player could be read, with the cache's age", () => {
    expect(checkBundle({ fresh: "ok", cachedAt: new Date(NOW.getTime() - 3 * DAY).toISOString() }, NOW, true).detail).toBe(
      "Qobuz's web player could be read (cached 3 days ago).",
    );
    expect(checkBundle({ fresh: "ok" }, NOW, true).detail).toBe("Qobuz's web player could be read.");
  });
  it("shortens the problem to one line", () => {
    const result = checkBundle({ fresh: "failed", problem: "bad\nthing https://x.example/a?token=abc" }, NOW, true);
    expect(result.detail).not.toContain("\n");
    expect(result.detail).not.toContain("abc");
  });
});

describe("checkAccounts", () => {
  const a = (service: string, status: string, extra: object = {}) =>
    ({ service, label: service.toUpperCase(), status, saved: status !== "signed-out" && status !== "needs-client-id", ...extra }) as never;
  const BUNDLE_FIX = "Qobuz may have changed its web player; managed playlists on Qobuz stop until crosstune is updated.";
  const AGAIN = "Try again later; if it stays, see Troubleshooting in the README.";
  it("gives one result a service, in order", () => {
    const results = checkAccounts([a("qobuz", "connected"), a("tidal", "signed-out"), a("spotify", "needs-client-id")], NOW);
    expect(results.map((r) => [r.label, r.status])).toEqual([["QOBUZ", "ok"], ["TIDAL", "skip"], ["SPOTIFY", "skip"]]);
  });
  it.each([
    ["connected", {}, "ok", "Connected.", undefined],
    ["connected, ends in 60 days", { endsAt: NOW.getTime() + 60 * DAY }, "ok", /^Connected; the sign-in ends on /, undefined],
    ["connected, ends in 13 days", { endsAt: NOW.getTime() + 13 * DAY }, "warn", /^Connected, but the sign-in ends on /, "Run crosstune login tidal."],
    ["connected, ended", { endsAt: NOW.getTime() - DAY }, "warn", /sign-in was due to end on/, "Run crosstune login tidal."],
    ["saved, offline", { status: "connected", verified: false }, "skip", "A sign-in is saved; not checked offline.", undefined],
    ["saved, offline, ends in 60 days", { status: "connected", verified: false, endsAt: NOW.getTime() + 60 * DAY }, "skip", "A sign-in is saved; not checked offline.", undefined],
    ["saved, offline, ends in 13 days", { status: "connected", verified: false, endsAt: NOW.getTime() + 13 * DAY }, "warn", /^Connected, but the sign-in ends on /, "Run crosstune login tidal."],
    ["saved, offline, ended", { status: "connected", verified: false, endsAt: NOW.getTime() - DAY }, "warn", /sign-in was due to end on/, "Run crosstune login tidal."],
    ["expired", { status: "expired" }, "fail", "The sign-in has run out.", "Run crosstune login tidal."],
    ["unreachable, bundle-extraction", { status: "unreachable", problemKind: "bundle-extraction", problem: "App id not found" }, "fail", "Qobuz's web player could not be read, so the sign-in could not be checked.", BUNDLE_FIX],
    ["unreachable, network", { status: "unreachable", problemKind: "network", problem: "TIDAL could not be reached" }, "fail", "It could not be reached.", "Check your connection, then run crosstune doctor again."],
    ["unreachable, timeout", { status: "unreachable", problemKind: "timeout", problem: "timed out" }, "fail", "It could not be reached.", "Check your connection, then run crosstune doctor again."],
    ["unreachable, rate-limited", { status: "unreachable", problemKind: "rate-limited", problem: "HTTP 429" }, "fail", "It answered with a problem: HTTP 429.", AGAIN],
    ["unreachable, api-response", { status: "unreachable", problemKind: "api-response", problem: "HTTP 403 Forbidden." }, "fail", "It answered with a problem: HTTP 403 Forbidden.", AGAIN],
    ["unreachable, a kind it does not know", { status: "unreachable", problemKind: "banana", problem: "odd" }, "fail", "It answered with a problem: odd.", AGAIN],
    ["unreachable, no kind", { status: "unreachable", problem: "ECONNRESET" }, "fail", "It answered with a problem: ECONNRESET.", AGAIN],
    ["unreachable, no kind and no problem", { status: "unreachable" }, "fail", "It answered with a problem.", AGAIN],
    ["unchecked (no answer in time)", { status: "unchecked", problem: "no answer within 8 seconds" }, "warn", "Could not check: no answer within 8 seconds", "Run crosstune doctor again; if it stays, see Troubleshooting."],
    ["signed out", { status: "signed-out", saved: false }, "skip", "Not set up.", undefined],
    ["needs a client id", { status: "needs-client-id", saved: false }, "skip", "Not set up.", undefined],
    ["a status it does not know", { status: "banana" }, "warn", /^Could not check: /, "Run crosstune doctor again; if it stays, see Troubleshooting."],
  ] as const)("%s", (_name, extra, status, detail, fix) => {
    const result = checkAccounts([a("tidal", "connected", extra)], NOW).find((r) => r.id === "account-tidal");
    expect(result?.status).toBe(status);
    if (typeof detail === "string") {
      expect(result?.detail).toBe(detail);
    } else {
      expect(result?.detail).toMatch(detail);
    }
    expect(result?.fix).toBe(fix);
  });
  it("says when a sign-in ends, with a local date", () => {
    const endsAt = new Date(2027, 0, 5, 12).getTime();
    const [result] = checkAccounts([a("qobuz", "connected", { endsAt })], NOW);
    expect(result?.status).toBe("ok");
    expect(result?.detail).toContain("ends on 2027-01-05");
  });
  it("warns within 14 days", () => {
    const [result] = checkAccounts([a("tidal", "connected", { endsAt: NOW.getTime() + 13 * DAY })], NOW);
    expect(result?.status).toBe("warn");
    expect(result?.fix).toBe("Run crosstune login tidal.");
    const [later] = checkAccounts([a("tidal", "connected", { endsAt: NOW.getTime() + 15 * DAY })], NOW);
    expect(later?.status).toBe("ok");
  });
  it("shortens a service's problem to one line, with its secrets hidden", () => {
    const [result] = checkAccounts([a("spotify", "unreachable", { problem: "ECONNRESET\nsecret=abc" })], NOW);
    expect(result?.detail).toContain("ECONNRESET");
    expect(result?.detail).not.toContain("abc");
    expect(result?.detail).not.toContain("\n");
  });
  it("an empty list is one warn line, with its fix", () => {
    const results = checkAccounts([], NOW);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: "warn", detail: "No music service is connected.", fix: "Run crosstune login." });
  });
  it("a sign-in whose end has passed is a warn saying it was due", () => {
    const endsAt = new Date(2026, 10, 20, 12).getTime();
    const [result] = checkAccounts([a("qobuz", "connected", { endsAt })], NOW);
    expect(result?.status).toBe("warn");
    expect(result?.detail).toBe("QOBUZ's sign-in was due to end on 2026-11-20; sign in again.");
    expect(result?.detail).not.toContain("ends on");
    expect(result?.fix).toBe("Run crosstune login qobuz.");
  });
  it.each([
    ["every service signed out", [a("qobuz", "signed-out"), a("tidal", "signed-out"), a("spotify", "needs-client-id")], true],
    ["one expired, its sign-in still saved", [a("qobuz", "signed-out"), a("tidal", "expired")], false],
    ["Qobuz unreachable, its sign-in saved", [a("qobuz", "unreachable", { problemKind: "bundle-extraction" }), a("tidal", "signed-out")], false],
    ["one saved, offline", [a("qobuz", "connected", { verified: false }), a("tidal", "signed-out")], false],
    ["one connected", [a("qobuz", "connected"), a("tidal", "signed-out")], false],
    ["an expired one with nothing saved", [a("qobuz", "signed-out"), a("tidal", "expired", { saved: false })], true],
  ] as const)("%s", (_name, answers, shown) => {
    const results = checkAccounts([...answers], NOW);
    expect(results[0]?.id === "accounts").toBe(shown);
    if (shown) {
      expect(results[0]).toMatchObject({ status: "warn", detail: "No music service is connected.", fix: "Run crosstune login." });
      expect(results.filter((r) => r.id === "accounts")).toHaveLength(1);
    }
  });
});

describe("checkPlaylists", () => {
  it.each([
    [[], "ok", "Nothing needs attention.", undefined],
    [["Daily has failed 3 times in a row; see crosstune for why."], "warn", "Daily has failed 3 times in a row; see crosstune for why.", "Run crosstune jobs digest, or open the Jobs page."],
    [
      ["Daily has failed 3 times in a row; see crosstune for why.", "Mix is paused.", "Link: its copies disagree."],
      "warn",
      "Daily has failed 3 times in a row; see crosstune for why (and 2 more).",
      "Run crosstune jobs digest, or open the Jobs page.",
    ],
    [["No full stop", "Second"], "warn", "No full stop (and 1 more)", "Run crosstune jobs digest, or open the Jobs page."],
  ] as const)("%j is %s", (lines, status, detail, fix) => {
    const result = checkPlaylists({ state: "read", lines: [...lines] });
    expect(result).toEqual({ id: "playlists", label: "Playlists", status, detail, ...(fix !== undefined && { fix }) });
  });
  it("shortens each line it shows to one line", () => {
    expect(checkPlaylists({ state: "read", lines: ["a\nb token=abc"] }).detail).toBe("a b token=...");
  });
  it("when the files the playlists are kept in cannot be read, says so in its own words", () => {
    expect(checkPlaylists({ state: "unreadable" })).toEqual({
      id: "playlists",
      label: "Playlists",
      status: "warn",
      detail: "Could not check your playlists: a file they are kept in cannot be read.",
      fix: "See the Kept files line above; if none is shown, run crosstune jobs list, and open the Jobs page for the linked playlists, to see which.",
    });
  });
});

describe("ago", () => {
  it.each([
    [30_000, "less than a minute ago"],
    [60_000, "1 minute ago"],
    [4 * 60_000, "4 minutes ago"],
    [3 * 3_600_000, "3 hours ago"],
    [2 * DAY, "2 days ago"],
  ])("%d is %s", (ms, text) => {
    expect(ago(ms)).toBe(text);
  });
});

describe("checkSchedule", () => {
  const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
  it("is skipped with nothing scheduled", () => {
    expect(checkSchedule({ scheduled: 0 }, NOW).status).toBe("skip");
  });
  it("is ok with a heartbeat within a day, saying how long ago", () => {
    const result = checkSchedule({ scheduled: 2, lastPassAt: at(4 * 60_000) }, NOW);
    expect(result.status).toBe("ok");
    expect(result.detail).toContain("4 minutes ago");
  });
  it("warns with none, an old one or an unreadable one, saying how to schedule", () => {
    for (const lastPassAt of [undefined, at(2 * DAY), "junk"]) {
      const result = checkSchedule({ scheduled: 1, ...(lastPassAt !== undefined && { lastPassAt }) }, NOW);
      expect(result.status).toBe("warn");
      expect(result.fix).toContain("crosstune serve");
      expect(result.fix).toContain("crosstune schedule print");
    }
    expect(checkSchedule({ scheduled: 1, lastPassAt: at(2 * DAY) }, NOW).detail).toContain("2 days ago");
  });
  it("a heartbeat in the future could not be told", () => {
    const result = checkSchedule({ scheduled: 1, lastPassAt: at(-3_600_000) }, NOW);
    expect(result.status).toBe("warn");
    expect(result.detail).toMatch(/^Could not check: /);
  });
});

describe("checkBackupDir, checkPort, checkWebFiles", () => {
  it.each([
    [{ set: false }, "skip"],
    [{ set: true, exists: true, writable: true }, "ok"],
    [{ set: true, exists: false }, "fail"],
    [{ set: true, exists: true, writable: false }, "fail"],
  ] as const)("backup folder %j is %s", (answer, status) => {
    const result = checkBackupDir(answer);
    expect(result.status).toBe(status);
    expect(result.fix !== undefined).toBe(status === "fail");
  });
  it("a missing backup folder may be on a disk that is not connected", () => {
    expect(checkBackupDir({ set: true, exists: false }).fix).toBe(
      "If it is on a disk that is not connected, connect it; otherwise create it, or choose another folder in Settings.",
    );
  });
  it("a port in use may be crosstune's own sign-in", () => {
    expect(checkPort({ port: 53683, state: "in-use" })).toEqual({
      id: "port",
      label: "Sign-in port",
      status: "warn",
      detail: "Port 53683 is in use: by crosstune itself if a sign-in is under way, or by another program.",
      fix: "A sign-in will ask you to paste the address it ends on; or stop the other program.",
    });
  });
  it.each([
    ["free", "ok"],
    ["ours", "ok"],
    ["in-use", "warn"],
    ["unknown", "warn"],
  ] as const)("port %s is %s", (state, status) => {
    const result = checkPort({ port: 53683, state });
    expect(result.status).toBe(status);
    expect(result.detail).toContain("53683");
    expect(result.fix !== undefined).toBe(status === "warn");
  });
  it("web files present or missing", () => {
    expect(checkWebFiles({ present: true }).status).toBe("ok");
    const missing = checkWebFiles({ present: false });
    expect(missing.status).toBe("fail");
    expect(missing.fix).toContain("npm run build");
  });
});

function goodProbes(over: Partial<DoctorProbes> = {}): DoctorProbes {
  return {
    now: () => NOW,
    platform: "linux",
    nodeVersion: "22.4.0",
    configDir: async () => ({ path: "/c", exists: true, mode: 0o700, writable: true }),
    files: async () => [{ name: "jobs.json", state: "ok", secret: false }],
    locks: async () => [],
    bundle: async () => ({ fresh: "ok" }),
    accounts: async () => [{ service: "qobuz", label: "Qobuz", status: "connected", saved: true }],
    schedule: async () => ({ scheduled: 0 }),
    attention: async () => ({ state: "read", lines: [] }),
    backupDir: async () => ({ set: false }),
    signInPort: async () => ({ port: 53683, state: "free" }),
    webFiles: async () => ({ present: true }),
    lastfm: async () => ({ on: false }),
    listenbrainz: async () => ({ on: false }),
    musicbrainz: async () => ({ on: false }),
    ...over,
  };
}

describe("runDoctor", () => {
  it("runs every check in the fixed order", async () => {
    const report = await runDoctor(goodProbes());
    expect(report.at).toBe(NOW.toISOString());
    expect(report.results.map((r) => r.id)).toEqual([
      "node", "config-dir", "files", "locks", "bundle", "account-qobuz", "schedule", "playlists", "backup-dir", "port", "web-files", "lastfm", "listenbrainz", "musicbrainz",
    ]);
    expect(report.failed).toBe(0);
    expect(report.warnings).toBe(0);
  });

  it("counts failed and warnings", async () => {
    const report = await runDoctor(
      goodProbes({
        nodeVersion: "16.0.0",
        webFiles: async () => ({ present: false }),
        signInPort: async () => ({ port: 53683, state: "in-use" }),
      }),
    );
    expect(report.failed).toBe(2);
    expect(report.warnings).toBe(1);
  });

  it("a throwing probe gives a warn and the others still run", async () => {
    const report = await runDoctor(
      goodProbes({
        locks: () => Promise.reject(new Error("EACCES\nsecret=hunter2")),
        files: () => {
          throw new Error("sync boom");
        },
      }),
    );
    const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));
    expect(byId["locks"]?.status).toBe("warn");
    expect(byId["locks"]?.detail).toMatch(/^Could not check: EACCES/);
    expect(byId["locks"]?.detail).not.toContain("hunter2");
    expect(byId["files"]?.status).toBe("warn");
    expect(byId["files"]?.detail).toContain("sync boom");
    expect(byId["web-files"]?.status).toBe("ok");
    expect(byId["locks"]?.fix).toBe("Run crosstune doctor again; if it stays, see Troubleshooting.");
  });

  it("a throwing attention probe is the Playlists check's Could not check; a hung one too", async () => {
    const report = await runDoctor(goodProbes({ attention: () => Promise.reject(new Error("links.json cannot be read")) }));
    const playlists = report.results.find((r) => r.id === "playlists");
    expect(playlists).toMatchObject({ label: "Playlists", status: "warn", detail: "Could not check: links.json cannot be read" });
    vi.useFakeTimers();
    const pending = runDoctor(goodProbes({ attention: () => new Promise(() => {}) }), { limitMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await pending).results.find((r) => r.id === "playlists")?.detail).toMatch(/^Could not check: /);
  });

  it("the Playlists check warns of what needs attention, and only warns", async () => {
    const report = await runDoctor(goodProbes({ attention: async () => ({ state: "read", lines: ["Daily has failed 3 times in a row; see crosstune for why."] }) }));
    expect(report.results.find((r) => r.id === "playlists")?.status).toBe("warn");
    expect(report.failed).toBe(0);
    expect(report.warnings).toBe(1);
  });

  it("the locks check is told the time", async () => {
    const report = await runDoctor(
      goodProbes({ locks: async () => [{ name: "jobs.lock", holder: { pid: 7, startedAt: new Date(NOW.getTime() - 2 * 3_600_000).toISOString(), host: "h" }, alive: true }] }),
    );
    expect(report.results.find((r) => r.id === "lock-jobs.lock")?.status).toBe("warn");
  });

  it("the kept files' chown fix names the config folder", async () => {
    const report = await runDoctor(
      goodProbes({ files: async () => [{ name: "jobs.json", state: "unreadable", problem: "cannot be read (EACCES)", owner: "other", secret: false }] }),
    );
    expect(report.results.find((r) => r.id === "file-jobs.json")?.fix).toBe(
      'It belongs to another user (was crosstune run with sudo?): sudo chown -R "$(id -un)" \'/c\'',
    );
  });

  it("Qobuz unreachable because its web player could not be read, and the bundle read failed", async () => {
    const report = await runDoctor(
      goodProbes({
        bundle: async () => ({ fresh: "failed", problem: "App id not found in bundle" }),
        accounts: async () => [
          { service: "qobuz", label: "Qobuz", status: "unreachable", saved: true, problemKind: "bundle-extraction", problem: "App id not found in bundle" },
          { service: "tidal", label: "TIDAL", status: "signed-out", saved: false },
          { service: "spotify", label: "Spotify", status: "needs-client-id", saved: false },
        ],
      }),
    );
    const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));
    expect(byId["bundle"]?.status).toBe("fail");
    expect(byId["accounts"]).toBeUndefined();
    expect(report.results.some((r) => r.detail === "No music service is connected.")).toBe(false);
    expect(byId["account-qobuz"]).toEqual({
      id: "account-qobuz",
      label: "Qobuz",
      status: "fail",
      detail: "Qobuz's web player could not be read, so the sign-in could not be checked.",
      fix: byId["bundle"]?.fix,
    });
  });

  it("every service signed out still gives the one warning", async () => {
    const report = await runDoctor(
      goodProbes({
        accounts: async () => [
          { service: "qobuz", label: "Qobuz", status: "signed-out", saved: false },
          { service: "tidal", label: "TIDAL", status: "signed-out", saved: false },
          { service: "spotify", label: "Spotify", status: "needs-client-id", saved: false },
        ],
      }),
    );
    expect(report.results.filter((r) => r.detail === "No music service is connected.")).toHaveLength(1);
  });

  it("a probe that never answers gives a warn after the limit, and no timer is left", async () => {
    vi.useFakeTimers();
    const pending = runDoctor(goodProbes({ webFiles: () => new Promise(() => {}) }), { limitMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    const report = await pending;
    const web = report.results.find((r) => r.id === "web-files");
    expect(web?.status).toBe("warn");
    expect(web?.detail).toMatch(/^Could not check: .*1 second/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer when everything answers", async () => {
    vi.useFakeTimers();
    await runDoctor(goodProbes());
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["connected", "fail"],
    ["expired", "fail"],
    ["unreachable", "fail"],
    ["unchecked", "fail"],
    ["signed-out", "skip"],
    ["needs-client-id", "skip"],
  ] as const)("a failed bundle read with Qobuz %s is %s", async (status, bundleStatus) => {
    const report = await runDoctor(
      goodProbes({
        bundle: async () => ({ fresh: "failed", problem: "x" }),
        accounts: async () => [{ service: "qobuz", label: "Qobuz", status, saved: status !== "signed-out" && status !== "needs-client-id" }],
      }),
    );
    expect(report.results.find((r) => r.id === "bundle")?.status).toBe(bundleStatus);
  });

  it("treats Qobuz as used when the accounts probe failed", async () => {
    const report = await runDoctor(
      goodProbes({ bundle: async () => ({ fresh: "failed", problem: "x" }), accounts: () => Promise.reject(new Error("no")) }),
    );
    expect(report.results.find((r) => r.id === "bundle")?.status).toBe("fail");
    expect(report.results.find((r) => r.id === "accounts")?.status).toBe("warn");
  });

  it("a check that throws on an answer it does not know is a warn, not a throw", async () => {
    const report = await runDoctor(goodProbes({ files: async () => null as never }));
    expect(report.results.find((r) => r.id === "files")?.status).toBe("warn");
  });
});

describe("no advice to remove a file", () => {
  const storeError = "/home/x/.config/crosstune/links.json cannot be read (Expected property name at position 2); fix or remove it";
  it.each([
    [storeError, ".../links.json cannot be read (Expected property name at position 2)"],
    ["x cannot be read; Fix or remove it.", "x cannot be read"],
    ["x cannot be read; fix or remove it, then run it again", "x cannot be read, then run it again"],
    ["nothing to strip", "nothing to strip"],
  ])("withoutAdvice(%j) is %j", (text, plain) => {
    expect(oneLine(withoutAdvice(text))).toBe(plain);
  });

  it("a probe rejecting with a store's error gives a detail without the advice", async () => {
    const report = await runDoctor(goodProbes({ schedule: () => Promise.reject(new Error(storeError)) }));
    const schedule = report.results.find((r) => r.id === "schedule");
    expect(schedule?.detail).toBe("Could not check: .../links.json cannot be read (Expected property name at position 2)");
    expect(schedule?.detail).not.toMatch(/\bremove\b/i);
  });

  const throwing = () => Promise.reject(new Error(storeError));
  const sweep: [string, Partial<DoctorProbes>][] = [
    ["every probe throwing a store's error", {
      configDir: throwing, files: throwing, locks: throwing, bundle: throwing, accounts: throwing, schedule: throwing,
      attention: throwing, backupDir: throwing, signInPort: throwing, webFiles: throwing, lastfm: throwing, listenbrainz: throwing, musicbrainz: throwing,
    }],
    ["every probe answering badly", {
      configDir: async () => ({ path: "/c d", exists: true, mode: 0o755, writable: false, owner: "you" }),
      files: async () => [
        { name: "jobs.json", state: "partly", problem: `job x: ${storeError}`, skipped: 1, secret: false },
        { name: "links.json", state: "unreadable", problem: storeError, cost: "the link is lost", secret: false },
        { name: "matches.json", state: "unreadable", problem: "cannot be read (EACCES)", owner: "other", secret: false },
        { name: "settings.json", state: "ok", mode: 0o644, secret: true },
      ],
      locks: async () => [{ name: "a.lock", alive: true }, { name: "b.lock", alive: false, holder: { pid: 1, startedAt: "junk", host: "h" } }],
      bundle: async () => ({ fresh: "failed", problem: storeError }),
      accounts: async () => [
        { service: "qobuz", label: "Qobuz", status: "unreachable", saved: true, problemKind: "api-response", problem: storeError },
        { service: "tidal", label: "TIDAL", status: "unchecked", saved: true, problem: storeError },
        { service: "spotify", label: "Spotify", status: "expired", saved: true, problem: storeError },
      ],
      schedule: async () => ({ scheduled: 2, lastPassAt: "junk" }),
      attention: async () => ({ state: "read", lines: [storeError, "two"] }),
      backupDir: async () => ({ set: true, exists: false }),
      signInPort: async () => ({ port: 53683, state: "in-use" }),
      webFiles: async () => ({ present: false }),
    }],
    ["the playlists' files unreadable, nothing connected", {
      attention: async () => ({ state: "unreadable" }),
      accounts: async () => [{ service: "qobuz", label: "Qobuz", status: "signed-out", saved: false }],
    }],
  ];
  it.each(sweep)("%s: no detail or fix says remove", async (_name, probes) => {
    const report = await runDoctor(goodProbes(probes));
    for (const result of report.results) {
      expect(result.detail).not.toMatch(/\bremove\b/i);
      expect(result.fix ?? "").not.toMatch(/\bremove\b/i);
    }
  });
});

describe("formatDoctor", () => {
  it("writes one line a check, the fix indented, and a closing line", () => {
    const text = formatDoctor({
      at: NOW.toISOString(),
      failed: 2,
      warnings: 1,
      results: [
        { id: "node", label: "Node", status: "ok", detail: "Version 22.4.0." },
        { id: "a", label: "Port", status: "warn", detail: "In use.", fix: "Paste the address." },
        { id: "b", label: "Web page files", status: "fail", detail: "Missing.", fix: "Run npm run build." },
        { id: "c", label: "Backup folder", status: "skip", detail: "Not set." },
      ],
    });
    expect(text.split("\n")).toEqual([
      "ok    Node: Version 22.4.0.",
      "warn  Port: In use.",
      "      Paste the address.",
      "fail  Web page files: Missing.",
      "      Run npm run build.",
      "skip  Backup folder: Not set.",
      "",
      "2 problems, 1 warning.",
    ]);
  });
  it("closes with All good., or just the warnings", () => {
    const ok = { id: "n", label: "Node", status: "ok" as const, detail: "d" };
    expect(formatDoctor({ at: "", failed: 0, warnings: 0, results: [ok] }).endsWith("All good.")).toBe(true);
    expect(formatDoctor({ at: "", failed: 0, warnings: 3, results: [ok] }).endsWith("3 warnings.")).toBe(true);
    expect(formatDoctor({ at: "", failed: 1, warnings: 0, results: [ok] }).endsWith("1 problem.")).toBe(true);
  });
});

describe("oneLine", () => {
  it("collapses whitespace and newlines", () => {
    expect(oneLine("a\n  b\r\n\tc")).toBe("a b c");
  });
  it("shortens with ...", () => {
    const out = oneLine("word ".repeat(100), 40);
    expect(out).toHaveLength(40);
    expect(out.endsWith("...")).toBe(true);
    expect(oneLine("short", 40)).toBe("short");
    expect(oneLine("x ".repeat(200).trim()).length).toBeLessThanOrEqual(160);
  });
  it("keeps only the scheme and host of a URL", () => {
    expect(oneLine("failed https://ntfy.sh/topic?auth=abc now")).toBe("failed https://ntfy.sh/... now");
    expect(oneLine("GET https://user:pw@api.example.com/v1/x?code=1 failed")).not.toMatch(/pw|code=1/);
  });
  it("hides an Authorization line and Bearer tokens", () => {
    expect(oneLine("sent\nAuthorization: Bearer abc\nmore")).toBe("sent Authorization: ... more");
    expect(oneLine("header was Bearer abc.def-1 here")).toBe("header was Bearer ... here");
  });
  it("hides the values of secret-named pairs", () => {
    expect(oneLine("token=abc&x=1")).toBe("token=...&x=1");
    expect(oneLine('{"access_token":"abc","name":"Mix"}')).toBe('{"access_token":"...","name":"Mix"}');
    for (const name of ["secret", "PASSWORD", "passwd", "api_key", "auth", "code", "Signature", "refresh_token"]) {
      expect(oneLine(`${name}=hunter2 rest`)).toBe(`${name}=... rest`);
    }
  });
  it("hides a long run of letters and digits, but not a short id or a long word", () => {
    expect(oneLine("id a1b2c3d4e5f6a7b8c9d0e1f2a3b4 end")).toBe("id ... end");
    expect(oneLine("internationalizationconfiguration is long")).toBe("internationalizationconfiguration is long");
  });
  it("hides a quoted value whole, up to its closing quote", () => {
    expect(oneLine('{"password":"two words","x":"y"}')).toBe('{"password":"...","x":"y"}');
    expect(oneLine("password='two words' next")).toBe("password='...' next");
    expect(oneLine('token="a b c" ok')).toBe('token="..." ok');
  });
  it("hides an absolute path but its last segment", () => {
    expect(oneLine("ENOENT: no such file or directory, open '/home/arek/.config/crosstune/session.json'")).toBe(
      "ENOENT: no such file or directory, open '.../session.json'",
    );
    expect(oneLine("open /home/arek/.config/other/file now")).toBe("open .../file now");
    expect(oneLine('cannot read "/home/arek/a b/c"')).not.toContain("home");
    expect(oneLine("failed at C:\\Users\\arek\\notes\\a.json today")).toBe("failed at .../a.json today");
    expect(oneLine("see /etc/hosts")).toBe("see .../hosts");
  });
  it("hides an email address but its domain", () => {
    expect(oneLine("sent to bob.smith@example.com failed")).toBe("sent to ...@example.com failed");
    expect(oneLine("mailto:a+b@mail.example.org.")).toBe("mailto:...@mail.example.org.");
  });
  it("hides what follows a scheme-less host", () => {
    expect(oneLine("posting to ntfy.sh/mySecretTopicName failed")).toBe("posting to ntfy.sh/... failed");
    expect(oneLine("api.example.co.uk/v1/x?y=1")).toBe("api.example.co.uk/...");
  });
  it("leaves word pairs, dates, fractions and service ids alone", () => {
    for (const text of ["use and/or here", "status ok/partial", "on 2026/11/27 at 3/4 speed", "track qobuz:12345678 and tidal:99"]) {
      expect(oneLine(text)).toBe(text);
    }
  });
  it.each([
    ["a".repeat(10_000)],
    ["a.".repeat(5000)],
    ["/a".repeat(5000)],
    ["a@".repeat(5000)],
    ["token=".repeat(1700)],
    ["x".repeat(9990) + "@"],
    ["https://" + "a".repeat(10_000)],
    ["a/".repeat(5000)],
    ["a1".repeat(5000) + " "],
    ["C:\\" + "a\\".repeat(3000)],
    ['password="' + "a".repeat(10_000)],
    ["a.b.c.".repeat(1600)],
  ])("is fast on a hostile string (%#)", (text) => {
    const start = performance.now();
    oneLine(text);
    expect(performance.now() - start).toBeLessThan(50);
  });
  it("leaves an ordinary sentence with a playlist name and a short id alone", () => {
    const text = 'Could not read playlist "Summer Hits 2024" (id 12345) from Qobuz.';
    expect(oneLine(text)).toBe(text);
  });
});

describe("checkLastfmConnection", () => {
  it("skips when off", () => expect(checkLastfmConnection({ on: false })).toMatchObject({ id: "lastfm", label: "Last.fm", status: "skip", detail: "Not turned on." }));
  it("skips when on but offline", () => expect(checkLastfmConnection({ on: true, offline: true }).status).toBe("skip"));
  it("is ok with the user and plays", () =>
    expect(checkLastfmConnection({ on: true, username: "rj", playcount: 12 })).toMatchObject({ status: "ok", detail: "Signed in as rj, 12 plays." }));
  it.each(["bad-credentials", "no-user"] as const)("fails on %s with the fix", (error) =>
    expect(checkLastfmConnection({ on: true, error })).toMatchObject({ status: "fail", fix: "Check the username and API key in Settings." }));
  it("fails when the key's owner needs Last.fm Pro, and says what to do", () =>
    expect(checkLastfmConnection({ on: true, error: "pro-required" })).toMatchObject({ status: "fail", fix: expect.stringContaining("Last.fm Pro") }));
  it.each(["rate-limited", "unavailable"] as const)("warns on %s", (error) =>
    expect(checkLastfmConnection({ on: true, error }).status).toBe("warn"));
});

describe("checkListenbrainzConnection", () => {
  it("skips when off", () => expect(checkListenbrainzConnection({ on: false })).toMatchObject({ id: "listenbrainz", label: "ListenBrainz", status: "skip" }));
  it("skips offline", () => expect(checkListenbrainzConnection({ on: true, offline: true }).status).toBe("skip"));
  it("is ok with the user", () => expect(checkListenbrainzConnection({ on: true, user: "rj" })).toMatchObject({ status: "ok", detail: "Signed in as rj." }));
  it("is ok without a user", () => expect(checkListenbrainzConnection({ on: true }).status).toBe("ok"));
  it("fails on a refused token and says to paste a new one", () =>
    expect(checkListenbrainzConnection({ on: true, error: "bad-credentials" })).toMatchObject({
      status: "fail",
      fix: "Paste a new token from listenbrainz.org/settings: crosstune settings listenbrainz <token>",
    }));
  it.each(["rate-limited", "unavailable"] as const)("warns on %s", (error) => expect(checkListenbrainzConnection({ on: true, error }).status).toBe("warn"));
});

describe("checkMusicbrainzConnection", () => {
  it("skips when off", () => expect(checkMusicbrainzConnection({ on: false })).toMatchObject({ id: "musicbrainz", label: "MusicBrainz", status: "skip" }));
  it("skips offline", () => expect(checkMusicbrainzConnection({ on: true, offline: true }).status).toBe("skip"));
  it("is ok when it answers", () => expect(checkMusicbrainzConnection({ on: true }).status).toBe("ok"));
  it("warns when unavailable", () => expect(checkMusicbrainzConnection({ on: true, error: "unavailable" }).status).toBe("warn"));
});

describe("checkCache", () => {
  it("says how full the cache is, and fails when it cannot be written", () => {
    expect(checkCache({ writable: true, sizeBytes: 12_500_000, maxBytes: 200_000_000 })).toMatchObject({ id: "cache", status: "ok", detail: "13 MB of 200 MB kept." });
    expect(checkCache({ writable: false, sizeBytes: 0, maxBytes: 200_000_000 })).toMatchObject({ status: "warn" });
  });
});

describe("checkAccounts with its own window", () => {
  const tidal = (endsAt: number) => [{ service: "tidal", label: "TIDAL", status: "connected", saved: true, endsAt }] as never;
  it("warns of a sign-in ending in 20 days when the window is 30 days", () => {
    expect(checkAccounts(tidal(NOW.getTime() + 20 * DAY), NOW, 30)[0]?.status).toBe("warn");
    expect(checkAccounts(tidal(NOW.getTime() + 20 * DAY), NOW)[0]?.status).toBe("ok");
  });
});
