import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ago,
  checkAccounts,
  checkBackupDir,
  checkBundle,
  checkConfigDir,
  checkFiles,
  checkLocks,
  checkNode,
  checkPort,
  checkSchedule,
  checkWebFiles,
  formatDoctor,
  oneLine,
  runDoctor,
  type CheckResult,
  type DoctorProbes,
} from "./doctor.js";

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
  ] as const)("%s is %s", (_name, answer, platform, status) => {
    expect(checkConfigDir(answer, platform).status).toBe(status);
  });
  it("tells what to run when too open, and what to do when missing", () => {
    expect(checkConfigDir({ ...base, mode: 0o755 }, "linux").fix).toBe("chmod 700 /home/x/.config/crosstune");
    expect(checkConfigDir({ ...base, exists: false }, "linux").fix).toContain("crosstune login");
  });
  it("without a known mode, says it could not tell who can read, and gives the chmod", () => {
    const result = checkConfigDir({ ...base, mode: undefined }, "linux");
    expect(result.detail).toBe("Could not check who can read /home/x/.config/crosstune.");
    expect(result.fix).toBe("chmod 700 /home/x/.config/crosstune");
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
  const f = (name: string, state: "ok" | "missing" | "unreadable", extra: object = {}) => ({ name, state, secret: false, ...extra });
  it("is one ok line when every file is ok or missing", () => {
    const results = checkFiles([f("jobs.json", "ok"), f("links.json", "missing"), f("tokens.json", "ok", { secret: true, mode: 0o600 })], "linux");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: "ok", label: "Kept files" });
    expect(results[0]?.detail).toContain("2");
  });
  it("has one line a bad file and no summary ok", () => {
    const results = checkFiles(
      [
        f("jobs.json", "unreadable", { problem: "Unexpected token\nin JSON" }),
        f("tokens.json", "ok", { secret: true, mode: 0o644 }),
        f("links.json", "ok"),
      ],
      "linux",
    );
    expect(statusOf(results)).toEqual(["fail", "warn"]);
    expect(results[0]?.detail).toContain("jobs.json");
    expect(results[0]?.detail).not.toContain("\n");
    expect(results[0]?.fix).toMatch(/fix or remove/i);
    expect(results[1]?.fix).toContain("chmod 600");
    expect(results[1]?.detail).toContain("tokens.json");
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
  const holder = { pid: 4242, startedAt: "2026-11-27T11:00:00.000Z", host: "box" };
  it("is one ok line with no locks", () => {
    expect(statusOf(checkLocks([]))).toEqual(["ok"]);
  });
  it.each([
    [true, "ok", "4242"],
    [false, "warn", "4242"],
    ["unknown", "ok", "another machine"],
  ] as const)("a holder alive=%s is %s", (alive, status, text) => {
    const [result] = checkLocks([{ name: "jobs.lock", holder, alive }]);
    expect(result?.status).toBe(status);
    expect(result?.detail).toContain(text);
    expect(result?.fix !== undefined).toBe(status === "warn");
  });
  it.each([true, false, "unknown"] as const)("a lock with no readable holder (alive=%s) is a warn", (alive) => {
    const [result] = checkLocks([{ name: "jobs.lock", alive }]);
    expect(result?.status).toBe("warn");
    expect(result?.detail).toBe("jobs.lock could not be read; crosstune replaces it by itself when it is stale.");
    expect(result?.fix).toBeDefined();
  });
  it("names the holder's host when it is on another machine", () => {
    const [result] = checkLocks([{ name: "jobs.lock", holder, alive: "unknown" }]);
    expect(result?.status).toBe("ok");
    expect(result?.detail).toContain("box");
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
  const a = (service: string, status: string, extra: object = {}) => ({ service, label: service.toUpperCase(), status, ...extra }) as never;
  it("gives one result a service, in order", () => {
    const results = checkAccounts([a("qobuz", "connected"), a("tidal", "signed-out"), a("spotify", "needs-client-id")], NOW);
    expect(results.map((r) => [r.label, r.status])).toEqual([["QOBUZ", "ok"], ["TIDAL", "skip"], ["SPOTIFY", "skip"]]);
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
  it("fails on expired and unreachable", () => {
    const results = checkAccounts(
      [a("qobuz", "connected"), a("tidal", "expired"), a("spotify", "unreachable", { problem: "ECONNRESET\nsecret=abc" })],
      NOW,
    );
    expect(results.map((r) => r.status)).toEqual(["ok", "fail", "fail"]);
    expect(results[1]?.fix).toContain("crosstune login tidal");
    expect(results[2]?.detail).toContain("ECONNRESET");
    expect(results[2]?.detail).not.toContain("abc");
    expect(results[2]?.detail).not.toContain("\n");
  });
  it("says a saved sign-in was not checked when it was not verified (offline)", () => {
    const [plain, ends] = checkAccounts(
      [a("qobuz", "connected", { verified: false }), a("tidal", "connected", { verified: false, endsAt: NOW.getTime() + 60 * DAY })],
      NOW,
    );
    expect(plain).toMatchObject({ status: "ok", detail: "Connected (not checked: offline)." });
    expect(ends?.status).toBe("ok");
    expect(ends?.detail).toMatch(/ends on \d{4}-\d{2}-\d{2} \(not checked: offline\)\.$/);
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
  it("adds one warn line first when nothing is connected", () => {
    const results = checkAccounts([a("qobuz", "signed-out"), a("tidal", "expired")], NOW);
    expect(results.map((r) => r.status)).toEqual(["warn", "skip", "fail"]);
    expect(results[0]?.detail).toBe("No music service is connected.");
    expect(results[0]?.fix).toBeDefined();
  });
  it("does not know a status it was not told of", () => {
    const [, result] = checkAccounts([a("qobuz", "banana")], NOW);
    expect(result?.status).toBe("warn");
    expect(result?.detail).toMatch(/^Could not check: /);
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
    accounts: async () => [{ service: "qobuz", label: "Qobuz", status: "connected" }],
    schedule: async () => ({ scheduled: 0 }),
    backupDir: async () => ({ set: false }),
    signInPort: async () => ({ port: 53683, state: "free" }),
    webFiles: async () => ({ present: true }),
    ...over,
  };
}

describe("runDoctor", () => {
  it("runs every check in the fixed order", async () => {
    const report = await runDoctor(goodProbes());
    expect(report.at).toBe(NOW.toISOString());
    expect(report.results.map((r) => r.id)).toEqual([
      "node", "config-dir", "files", "locks", "bundle", "account-qobuz", "schedule", "backup-dir", "port", "web-files",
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
    expect(byId["locks"]?.fix).toBeDefined();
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

  it("the bundle is skipped when no Qobuz account is connected or expired, and fails when one is", async () => {
    const failing = { bundle: async () => ({ fresh: "failed" as const, problem: "x" }) };
    const statusOfBundle = async (status: "connected" | "expired" | "signed-out") =>
      (await runDoctor(goodProbes({ ...failing, accounts: async () => [{ service: "qobuz", label: "Qobuz", status }] }))).results.find(
        (r) => r.id === "bundle",
      )?.status;
    expect(await statusOfBundle("connected")).toBe("fail");
    expect(await statusOfBundle("expired")).toBe("fail");
    expect(await statusOfBundle("signed-out")).toBe("skip");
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
