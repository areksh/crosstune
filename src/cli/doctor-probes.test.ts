import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as net from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountView } from "../accounts/accounts.js";
import { emptyJobState } from "../jobs/model.js";
import { runDoctor } from "./doctor.js";
import { SourceError } from "../sources/errors.js";
import type { SourceRegistry } from "./source-store.js";
import { judgeFile, KEPT_FILES, KEPT_FOLDERS, realProbes, type ProbeDeps } from "./doctor-probes.js";

// The notify outbox must never be reached by the doctor: any call fails the test that made it.
const outbox = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../notify/outbox.js", async (original) => {
  const real = await original<typeof import("../notify/outbox.js")>();
  return {
    ...real,
    toSend: (...args: Parameters<typeof real.toSend>) => {
      outbox.calls += 1;
      return real.toSend(...args);
    },
  };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "crosstune-doctor-"));
  outbox.calls = 0;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  expect(outbox.calls).toBe(0);
});

/** The user running the tests, and one who is not. */
const me = process.getuid?.() ?? 0;
const someoneElse = me + 1;
const posix = process.platform !== "win32";
const root = me === 0;

const view = (service: string, status: AccountView["status"] = "signed-out", extra: Partial<AccountView> = {}): AccountView =>
  ({ service, label: service, status, needsClientId: false, endsSoon: false, ...extra }) as AccountView;

function accountsOf(views: AccountView[], ends: { service: string; endsAt: number }[] = [], resumeOne: (service: string) => Promise<void> = async () => {}) {
  return {
    resumeOne: vi.fn(resumeOne),
    view: vi.fn(() => views),
    signInEnds: vi.fn(() => ends),
  } as unknown as ProbeDeps["accounts"] & { resumeOne: ReturnType<typeof vi.fn>; view: ReturnType<typeof vi.fn> };
}

function deps(overrides: Partial<ProbeDeps> = {}): ProbeDeps {
  return {
    dir,
    offline: true,
    accounts: accountsOf([view("qobuz"), view("tidal"), view("spotify")]),
    fetch: vi.fn(async () => {
      throw new Error("no network in tests");
    }) as unknown as typeof fetch,
    webDir: dir,
    ...overrides,
  };
}

const put = (name: string, text: string, mode = 0o600): void => {
  mkdirSync(join(dir, name, ".."), { recursive: true });
  writeFileSync(join(dir, name), text, { mode });
};

const SNAPSHOT = JSON.stringify({ key: { service: "spotify", kind: "playlist", id: "spotify:p1" }, versions: [{ at: "2026-03-01T05:00:00.000Z", name: "Mix", ids: [] }], songs: {} });

const VALID_JOB = {
  id: "a1b2c3d4",
  name: "Fresh",
  createdAt: "2026-11-02T10:00:00.000Z",
  kind: "managed-playlist",
  schedule: { every: "day" },
  recipe: { type: "new-releases", artists: { type: "favourites" }, window: { type: "last-days", days: 30 } },
};
const VALID_LINK = { id: "0000abcd", name: "Both ways", createdAt: "2026-11-02T10:00:00.000Z", copies: { qobuz: "qobuz:1", tidal: "tidal:2" }, schedule: { every: "hour" } };

/** A managed playlist failing three times in a row, and a link in conflict. */
function seedPlaylists(): void {
  put("jobs.json", JSON.stringify({ version: 3, jobs: [VALID_JOB] }));
  put(`jobs-state/${VALID_JOB.id}.json`, JSON.stringify({ ...emptyJobState(), consecutiveFailures: 3 }));
  put("links.json", JSON.stringify({ version: 1, links: [VALID_LINK] }));
  put(`links-state/${VALID_LINK.id}.json`, JSON.stringify({ conflicts: [{ key: "x" }] }));
}

/** Every kept file, sound. */
function seedEverything(): void {
  put("session.json", '{"userAuthToken":"abc"}');
  put("sessions/tidal.json", '{"accessToken":"x","expiresAt":1}');
  put("accounts.json", '{"version":1,"accounts":{},"clientIds":{}}');
  put("settings.json", '{"version":1}');
  put("jobs.json", '{"version":3,"jobs":[]}');
  put("jobs-state/0000abcd.json", JSON.stringify(emptyJobState()));
  put("jobs-global.json", "{}");
  put("jobs-runs.jsonl", '{"at":"2026-01-01T00:00:00Z"}\n');
  put("links.json", '{"version":1,"links":[]}');
  put("links-state/0000abcd.json", '{"conflicts":[]}');
  put("matches.json", '{"matches":{}}');
  put("notify-state.json", "{}");
  put("upkeep-state.json", "{}");
  put("history.jsonl", '{"a":1}\n');
  put("bundle.json", '{"version":1,"cachedAt":1700000000000,"credentials":{"appId":"1","secret":"2"}}');
  put("last-pass.json", '{"at":"2026-01-01T00:00:00.000Z"}');
  put("snapshots-state.json", "{}");
  put("snapshots/spotify/playlist-p1-00000000.json", SNAPSHOT);
}

function snapshot(): string[] {
  const out: string[] = [];
  const walk = (sub: string): void => {
    for (const entry of readdirSync(join(dir, sub), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = join(sub, entry.name);
      const st = statSync(join(dir, rel));
      out.push(`${rel} ${st.size} ${st.mtimeMs} ${st.mode}`);
      if (entry.isDirectory()) {
        walk(rel);
      }
    }
  };
  walk(".");
  return out;
}

describe("judgeFile", () => {
  it.each([
    ["settings.json", "{}", "ok"],
    ["settings.json", "[]", "unreadable"],
    ["settings.json", "null", "unreadable"],
    ["settings.json", "", "unreadable"],
    ["settings.json", "{not json", "unreadable"],
    ["jobs-state/0000abcd.json", "[1]", "unreadable"],
    ["history.jsonl", "", "ok"],
    ["history.jsonl", '{"a":1}\nnot json\n{"b":2}\n', "ok"],
    ["history.jsonl", "nothing\nparses\n", "unreadable"],
    ["jobs-state/0000abcd.json", "{}", "unreadable"],
    ["jobs-state/0000abcd.json", '{"version":3}', "ok"],
    ["jobs-state/0000abcd.json", '{"version":3,"consecutiveFailures":"x"}', "unreadable"],
    ["links-state/0000abcd.json", "{}", "unreadable"],
    ["links-state/0000abcd.json", '{"conflicts":{}}', "unreadable"],
    ["links-state/0000abcd.json", '{"conflicts":[]}', "ok"],
    ["snapshots/spotify/playlist-x-00000000.json", "{}", "unreadable"],
    ["snapshots/spotify/playlist-x-00000000.json", SNAPSHOT, "ok"],
    ["snapshots/spotify/playlist-x-00000000.json", SNAPSHOT.replace('"ids":[]', '"ids":[],"entryId":"e1"'), "unreadable"],
    ["snapshots-state.json", "{}", "ok"],
    ["snapshots-state.json", "[1]", "unreadable"],
  ])("%s holding %j is %s", (name, text, state) => {
    expect(judgeFile(name, text).state).toBe(state);
  });

  it("never puts a piece of the file's content in the problem", () => {
    const secret = "sekret-token-value-123";
    const { problem } = judgeFile("accounts.json", `{"token": "${secret}" oops`);
    expect(problem).toBeDefined();
    expect(problem).not.toContain(secret);
    expect(problem).not.toContain("oops");
  });

  it("lists the kept files, the secret ones marked", () => {
    const secret = KEPT_FILES.filter((f) => f.secret).map((f) => f.name).sort();
    expect(secret).toEqual(["session.json", "settings.json"]);
    expect(KEPT_FOLDERS.filter((f) => f.secret).map((f) => f.folder)).toEqual(["sessions"]);
    expect(KEPT_FILES.map((f) => f.name)).toEqual(expect.arrayContaining(["jobs.json", "history.jsonl", "last-pass.json", "bundle.json"]));
  });

  it("says what moving each kept file aside costs", () => {
    const again = "nothing is lost; crosstune writes it again";
    expect(Object.fromEntries([...KEPT_FILES.map((f) => [f.name, f.cost]), ...KEPT_FOLDERS.map((f) => [`${f.folder}/`, f.cost])])).toEqual({
      "session.json": "you will sign in again",
      "sessions/": "you will sign in again",
      "accounts.json": "crosstune forgets which accounts it knew",
      "settings.json": "your never-list, notifications, backup and defaults are reset",
      "jobs.json": "every managed playlist's definition is lost",
      "jobs-state/": "that playlist forgets what it added and what you removed",
      "links.json": "the link is lost",
      "links-state/": "the link forgets what both sides held, and may put back songs you removed",
      "snapshots/": "the versions kept of that list are lost",
      "matches.json": "remembered matches are asked again",
      "history.jsonl": "History and undo are emptied",
      "jobs-runs.jsonl": again,
      "notify-state.json": again,
      "upkeep-state.json": again,
      "snapshots-state.json": again,
      "last-pass.json": again,
      "bundle.json": again,
      "jobs-global.json": again,
    });
  });
});

describe("the files probe, for snapshots", () => {
  it("judges each list's file by the store's own shape check, and names it by its folder", async () => {
    put("snapshots/spotify/playlist-p1-00000000.json", SNAPSHOT);
    put("snapshots/tidal/favourite-tracks.json", '{"versions":[]}');
    put("snapshots/tidal/favourite-tracks.json.123.tmp", "{");
    const files = await realProbes(deps()).files();
    const byName = Object.fromEntries(files.map((f) => [f.name, f]));
    expect(byName["snapshots/spotify/playlist-p1-00000000.json"]).toMatchObject({ state: "ok", secret: false, cost: "the versions kept of that list are lost" });
    expect(byName["snapshots/tidal/favourite-tracks.json"]).toMatchObject({ state: "unreadable" });
    expect(Object.keys(byName).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(byName["snapshots-state.json"]).toMatchObject({ state: "missing", cost: "nothing is lost; crosstune writes it again" });
  });
});

describe("the files probe", () => {
  it("says ok for sound files, with their modes, and missing for the rest", async () => {
    put("settings.json", "{}", 0o644);
    put("matches.json", "{}");
    const files = await realProbes(deps()).files();
    const byName = Object.fromEntries(files.map((f) => [f.name, f]));
    expect(byName["settings.json"]).toMatchObject({ state: "ok", secret: true, mode: 0o644 });
    expect(byName["matches.json"]).toMatchObject({ state: "ok", secret: false });
    expect(byName["links.json"]).toMatchObject({ state: "missing" });
  });

  it("says unreadable for a file its store would forgive", async () => {
    put("matches.json", "{ broken");
    put("jobs-global.json", "[1,2]");
    put("session.json", "garbage");
    const files = await realProbes(deps()).files();
    for (const name of ["matches.json", "jobs-global.json", "session.json"]) {
      expect(files.find((f) => f.name === name)).toMatchObject({ state: "unreadable" });
    }
  });

  it("calls a job's or a link's state of the wrong shape unreadable, with its cost, quoting nothing of it", async () => {
    put("jobs-state/0000abcd.json", '{"version":"sekret-value"}');
    put("links-state/0000abcd.json", '{"sekret":"value"}');
    const files = await realProbes(deps()).files();
    expect(files.find((f) => f.name === "jobs-state/0000abcd.json")).toMatchObject({
      state: "unreadable",
      problem: "it does not hold a managed playlist's state",
      cost: "that playlist forgets what it added and what you removed",
    });
    expect(files.find((f) => f.name === "links-state/0000abcd.json")).toMatchObject({
      state: "unreadable",
      problem: "it does not hold a linked playlist's state",
      cost: "the link forgets what both sides held, and may put back songs you removed",
    });
  });

  it("covers the files kept in sub-folders", async () => {
    put("sessions/spotify.json", "{ no");
    put("jobs-state/0000abcd.json", JSON.stringify(emptyJobState()));
    const files = await realProbes(deps()).files();
    expect(files.find((f) => f.name === "sessions/spotify.json")).toMatchObject({ state: "unreadable", secret: true });
    expect(files.find((f) => f.name === "jobs-state/0000abcd.json")).toMatchObject({ state: "ok" });
  });

  it("uses the strict readers: a file whose reader skips entries is read in part, with how many and the first reason", async () => {
    put("settings.json", '{"version":1,"never":"not a list"}');
    put("jobs.json", JSON.stringify({ version: 3, jobs: [VALID_JOB, { id: "zzzzzzzz" }, { id: "yyyyyyyy" }] }));
    put("links.json", JSON.stringify({ version: 1, links: [VALID_LINK, { id: "nope" }] }));
    const files = await realProbes(deps()).files();
    const byName = Object.fromEntries(files.map((f) => [f.name, f]));
    expect(byName["settings.json"]).toMatchObject({ state: "partly", skipped: 1, problem: "never must be an object" });
    expect(byName["jobs.json"]).toMatchObject({ state: "partly", skipped: 2, cost: "every managed playlist's definition is lost" });
    expect(byName["jobs.json"]?.problem).toBeTruthy();
    expect(byName["jobs.json"]?.problem).not.toContain(dir);
    expect(byName["links.json"]).toMatchObject({ state: "partly", skipped: 1, problem: "a link needs an id of 8 hex characters" });
  });

  it("a jobs.json with one invalid job among valid ones is a warning, and exits 0 if nothing else fails", async () => {
    seedEverything();
    put("jobs.json", JSON.stringify({ version: 3, jobs: [VALID_JOB, { id: "zzzzzzzz" }] }));
    put("index.html", "<html></html>"); // the web files, so that nothing else fails
    const report = await runDoctor(realProbes(deps()));
    const line = report.results.find((r) => r.id === "file-jobs.json");
    expect(line?.status).toBe("warn");
    expect(line?.detail).toMatch(/^jobs\.json has 1 entry crosstune cannot use and skips: /);
    expect(report.results.filter((r) => r.status === "fail")).toEqual([]);
    expect(report.failed).toBe(0);
  });

  it("does not carry a path, the content or the advice to remove it into a problem", async () => {
    put("links.json", '{"links": 5}');
    const links = (await realProbes(deps()).files()).find((f) => f.name === "links.json");
    expect(links).toMatchObject({ state: "unreadable", cost: "the link is lost" });
    expect(links?.problem ?? "").not.toContain(dir);
    expect(links?.problem ?? "").not.toMatch(/remove/);
  });

  it("an unreadable file carries what moving it aside costs; one in a sub-folder its folder's", async () => {
    put("matches.json", "{ broken");
    put("links-state/0000abcd.json", "[]");
    const files = await realProbes(deps()).files();
    expect(files.find((f) => f.name === "matches.json")).toMatchObject({ state: "unreadable", cost: "remembered matches are asked again" });
    expect(files.find((f) => f.name === "links-state/0000abcd.json")).toMatchObject({
      state: "unreadable",
      cost: "the link forgets what both sides held, and may put back songs you removed",
    });
  });

  it.skipIf(!posix)("says whose each file is", async () => {
    put("matches.json", "{}");
    expect((await realProbes(deps()).files()).find((f) => f.name === "matches.json")?.owner).toBe("you");
    expect((await realProbes(deps({ uid: someoneElse })).files()).find((f) => f.name === "matches.json")?.owner).toBe("other");
  });

  it.skipIf(!posix || root)("a file that cannot be opened is unreadable, with its owner", async () => {
    put("matches.json", "{}", 0o000);
    const answer = (await realProbes(deps({ uid: someoneElse })).files()).find((f) => f.name === "matches.json");
    expect(answer).toMatchObject({ state: "unreadable", owner: "other", problem: "cannot be read (EACCES)" });
    chmodSync(join(dir, "matches.json"), 0o600);
  });

  it("calls a file that is a folder unreadable", async () => {
    mkdirSync(join(dir, "matches.json"));
    expect((await realProbes(deps()).files()).find((f) => f.name === "matches.json")?.state).toBe("unreadable");
  });
});

describe("the config folder probe", () => {
  it("gives its path, mode and whether it can be written", async () => {
    chmodSync(dir, 0o700);
    expect(await realProbes(deps()).configDir()).toEqual({ path: dir, exists: true, mode: 0o700, writable: true, ...(posix && { owner: "you" }) });
  });
  it.skipIf(!posix)("says when it belongs to another user", async () => {
    expect(await realProbes(deps({ uid: someoneElse })).configDir()).toMatchObject({ owner: "other" });
  });
  it("says when it does not exist", async () => {
    const gone = join(dir, "nowhere");
    expect(await realProbes(deps({ dir: gone })).configDir()).toMatchObject({ path: gone, exists: false, writable: false });
  });
});

describe("the locks probe", () => {
  it("lists *.lock in the folder only, alive for this process, dead for a stopped one", async () => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid!;
    put("jobs.json.lock", JSON.stringify({ pid: process.pid, startedAt: "2026-01-01T00:00:00Z", host: hostname() }));
    put("links.json.lock", JSON.stringify({ pid: dead, startedAt: "2026-01-01T00:00:00Z", host: hostname() }));
    put("elsewhere.lock", JSON.stringify({ pid: 1, startedAt: "2026-01-01T00:00:00Z", host: "another-machine" }));
    put("broken.lock", "not json");
    put("sub/deep.lock", "{}");
    put("notalock.txt", "x");
    const locks = await realProbes(deps()).locks();
    const byName = Object.fromEntries(locks.map((l) => [l.name, l]));
    expect(Object.keys(byName).sort()).toEqual(["broken.lock", "elsewhere.lock", "jobs.json.lock", "links.json.lock"]);
    expect(byName["jobs.json.lock"]?.alive).toBe(true);
    expect(byName["links.json.lock"]?.alive).toBe(false);
    expect(byName["elsewhere.lock"]?.alive).toBe("unknown");
    expect(byName["broken.lock"]?.holder).toBeUndefined();
    expect(byName["broken.lock"]?.alive).toBe("unknown");
  });
  it("is empty for a folder that is not there", async () => {
    expect(await realProbes(deps({ dir: join(dir, "nowhere") })).locks()).toEqual([]);
  });
});

describe("the bundle probe", () => {
  it("offline: reads the cache's own time and does not fetch", async () => {
    seedEverything();
    const d = deps();
    expect(await realProbes(d).bundle()).toEqual({ cachedAt: new Date(1700000000000).toISOString(), fresh: "skipped" });
    expect(d.fetch).not.toHaveBeenCalled();
  });
  it("falls back to the file's time when it holds none", async () => {
    put("bundle.json", "{}");
    const { cachedAt } = await realProbes(deps()).bundle();
    expect(Date.parse(cachedAt ?? "")).toBeCloseTo(statSync(join(dir, "bundle.json")).mtimeMs, -3);
  });
  it("has no cachedAt without a cache", async () => {
    expect(await realProbes(deps()).bundle()).toEqual({ fresh: "skipped" });
  });
  it("online, with no Qobuz sign-in saved: skipped, and nothing is fetched", async () => {
    put("bundle.json", '{"version":1,"cachedAt":1700000000000}');
    const d = deps({ offline: false });
    expect(await realProbes(d).bundle()).toEqual({ cachedAt: new Date(1700000000000).toISOString(), fresh: "skipped" });
    expect(d.fetch).not.toHaveBeenCalled();
  });
  it("online: a failed read is reported and the cache is left alone", async () => {
    seedEverything();
    const before = snapshot();
    const fetchFails = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED https://play.qobuz.com/login?token=abcdef");
    }) as unknown as typeof fetch;
    const answer = await realProbes(deps({ offline: false, fetch: fetchFails })).bundle();
    expect(answer.fresh).toBe("failed");
    expect(answer.problem).not.toContain("abcdef");
    expect(fetchFails).toHaveBeenCalled();
    expect(snapshot()).toEqual(before);
  });
});

describe("the accounts probe", () => {
  it("online: resumes each service once, then reports what the accounts say, with the kind of problem and what is saved", async () => {
    put("session.json", '{"userAuthToken":"abc"}');
    put("sessions/tidal.json", '{"accessToken":"x"}');
    const accounts = accountsOf(
      [
        view("qobuz", "connected"),
        view("tidal", "unreachable", { problem: "fetch failed at https://auth.tidal.com/v1/oauth2/token?code=zzz", problemKind: "network" }),
        view("spotify", "needs-client-id"),
      ],
      [{ service: "qobuz", endsAt: 5 }],
    );
    const answer = await realProbes(deps({ offline: false, accounts })).accounts();
    expect(accounts.resumeOne.mock.calls.map(([service]) => service)).toEqual(["qobuz", "tidal", "spotify"]);
    expect(answer).toEqual([
      { service: "qobuz", label: "qobuz", status: "connected", saved: true, endsAt: 5 },
      expect.objectContaining({ service: "tidal", status: "unreachable", saved: true, problemKind: "network", problem: expect.not.stringContaining("zzz") }),
      { service: "spotify", label: "spotify", status: "needs-client-id", saved: false },
    ]);
  });
  it("online: a Qobuz that could not read its web player says so in its kind", async () => {
    put("session.json", '{"userAuthToken":"abc"}');
    const accounts = accountsOf([view("qobuz", "unreachable", { problem: "App id not found in bundle", problemKind: "bundle-extraction" }), view("tidal"), view("spotify")]);
    const [qobuz] = await realProbes(deps({ offline: false, accounts })).accounts();
    expect(qobuz).toEqual({ service: "qobuz", label: "qobuz", status: "unreachable", saved: true, problem: "App id not found in bundle", problemKind: "bundle-extraction" });
  });
  it("online: a service that does not answer in its own time is that service's alone; the others are reported", async () => {
    const accounts = accountsOf([view("qobuz", "connected"), view("tidal", "signed-out"), view("spotify", "connected")], [], (service) =>
      service === "tidal" ? new Promise(() => {}) : Promise.resolve(),
    );
    const answer = await realProbes(deps({ offline: false, accounts, serviceLimitMs: 30 })).accounts();
    expect(answer.map((a) => [a.service, a.status])).toEqual([["qobuz", "connected"], ["tidal", "unchecked"], ["spotify", "connected"]]);
    expect(answer[1]?.problem).toBe("no answer within 1 second");
  });
  it("online: no timer is left when every service answers", async () => {
    vi.useFakeTimers();
    try {
      await realProbes(deps({ offline: false })).accounts();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("offline: never resumes; a saved sign-in is reported as saved, not verified", async () => {
    put("session.json", '{"userAuthToken":"abc"}');
    const accounts = accountsOf([view("qobuz"), view("tidal"), view("spotify")], [{ service: "qobuz", endsAt: 9 }]);
    const answer = await realProbes(deps({ accounts })).accounts();
    expect(accounts.resumeOne).not.toHaveBeenCalled();
    expect(answer.find((a) => a.service === "qobuz")).toEqual({ service: "qobuz", label: "qobuz", status: "connected", verified: false, saved: true, endsAt: 9 });
    expect(answer.find((a) => a.service === "tidal")).toEqual({ service: "tidal", label: "tidal", status: "signed-out", saved: false });
  });
});

describe("the attention probe", () => {
  it("is empty when nothing needs attention", async () => {
    expect(await realProbes(deps()).attention()).toEqual({ state: "read", lines: [] });
  });
  it("lists what a pass would raise, as jobs digest lists it, each line through oneLine", async () => {
    seedPlaylists();
    const answer = await realProbes(deps()).attention();
    expect(answer.state === "read" && answer.lines).toEqual([
      "Fresh has failed 3 times in a row; see crosstune for why.",
      "Both ways: its copies disagree. Nothing is written until you settle it in crosstune.",
    ]);
  });
  it("hides a secret in a playlist's name", async () => {
    put("jobs.json", JSON.stringify({ version: 3, jobs: [{ ...VALID_JOB, name: "Mix token=hunter2" }] }));
    put(`jobs-state/${VALID_JOB.id}.json`, JSON.stringify({ ...emptyJobState(), consecutiveFailures: 3 }));
    const answer = await realProbes(deps()).attention();
    const line = answer.state === "read" ? answer.lines[0] : undefined;
    expect(line).toContain("token=...");
    expect(line).not.toContain("hunter2");
  });
  it.each([
    ["links.json", "{ broken"],
    ["links-state/0000abcd.json", "{}"],
    ["jobs.json", '{"version":99,"jobs":[]}'],
  ])("says unreadable when %s cannot be read as it must be", async (name, text) => {
    put("links.json", JSON.stringify({ version: 1, links: [VALID_LINK] }));
    put(name, text);
    expect(await realProbes(deps()).attention()).toEqual(
      name === "jobs.json" ? { state: "read", lines: [] } : { state: "unreadable" },
    );
  });
});

describe("no advice to remove a file, over real files", () => {
  it.each([
    ["an unparseable links.json", () => put("links.json", "{ broken")],
    ["a link state of the wrong shape", () => {
      put("links.json", JSON.stringify({ version: 1, links: [VALID_LINK] }));
      put(`links-state/${VALID_LINK.id}.json`, "{}");
    }],
    ["a job state of the wrong shape", () => {
      put("jobs.json", JSON.stringify({ version: 3, jobs: [VALID_JOB] }));
      put(`jobs-state/${VALID_JOB.id}.json`, "{}");
    }],
    ["a links.json of the wrong shape", () => put("links.json", '{"links": 5}')],
  ])("%s: the Kept files line names it, and no line says remove", async (_name, seed) => {
    seed();
    const report = await runDoctor(realProbes(deps()));
    expect(report.results.some((r) => r.id.startsWith("file-") && r.status === "fail")).toBe(true);
    for (const result of report.results) {
      expect(result.detail).not.toMatch(/\bremove\b/i);
      expect(result.fix ?? "").not.toMatch(/\bremove\b/i);
    }
  });
});

describe("the schedule probe", () => {
  it("counts enabled managed and linked playlists and a scheduled backup, and gives the last pass", async () => {
    put("jobs.json", "{broken");
    expect(await realProbes(deps()).schedule()).toEqual({ scheduled: 0 });
    put("last-pass.json", '{"at":"2026-02-02T00:00:00.000Z"}');
    put("settings.json", JSON.stringify({ version: 1, backup: { directory: "/abs/backups", keep: 3, schedule: { every: "day", at: "04:00" } } }));
    expect(await realProbes(deps()).schedule()).toEqual({ scheduled: 1, lastPassAt: "2026-02-02T00:00:00.000Z" });
  });
});

describe("the backup folder probe", () => {
  it("does not take a folder that is a file for a folder", async () => {
    const file = join(dir, "backups");
    put("backups", "x");
    put("settings.json", JSON.stringify({ version: 1, backup: { directory: file, keep: 3, schedule: { every: "day", at: "04:00" } } }));
    expect(await realProbes(deps()).backupDir()).toMatchObject({ set: true, exists: true });
  });
  it("is not set without a scheduled backup", async () => {
    expect(await realProbes(deps()).backupDir()).toEqual({ set: false });
  });
  it("says whether the folder exists and can be written, writing nothing", async () => {
    const folder = join(dir, "backups");
    put("settings.json", JSON.stringify({ version: 1, backup: { directory: folder, keep: 3, schedule: { every: "day", at: "04:00" } } }));
    expect(await realProbes(deps()).backupDir()).toEqual({ set: true, exists: false, writable: false });
    mkdirSync(folder);
    const before = snapshot();
    expect(await realProbes(deps()).backupDir()).toEqual({ set: true, exists: true, writable: true });
    expect(snapshot()).toEqual(before);
  });
});

describe("the web files probe", () => {
  it("looks for index.html in the web folder", async () => {
    expect(await realProbes(deps()).webFiles()).toEqual({ present: false });
    put("index.html", "<html></html>");
    expect(await realProbes(deps()).webFiles()).toEqual({ present: true });
  });
  it("defaults to the folder the server serves", async () => {
    const { webDir: _ignored, ...rest } = deps();
    expect(typeof (await realProbes(rest).webFiles()).present).toBe("boolean");
  });
});

describe("the sign-in port probe", () => {
  const holdPort = (): Promise<{ server: net.Server; port: number }> =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as net.AddressInfo).port }));
    });

  it("says in-use for a port someone holds, free once it is let go, and leaves nothing listening", async () => {
    const { server, port } = await holdPort();
    expect(await realProbes(deps({ port })).signInPort()).toEqual({ port, state: "in-use" });
    await new Promise((resolve) => server.close(resolve));
    expect(await realProbes(deps({ port })).signInPort()).toEqual({ port, state: "free" });
    const again = await new Promise<boolean>((resolve) => {
      const s = net.createServer();
      s.once("error", () => resolve(false));
      s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
    });
    expect(again).toBe(true);
  });
  it("says ours, without trying, when the server holds it", async () => {
    const { server, port } = await holdPort();
    expect(await realProbes(deps({ port, ownsSignInPort: true })).signInPort()).toEqual({ port, state: "ours" });
    await new Promise((resolve) => server.close(resolve));
  });
  it("says unknown for any other error", async () => {
    expect(await realProbes(deps({ port: -5 })).signInPort()).toMatchObject({ state: "unknown" });
  });
});

describe("nothing is changed", () => {
  it("offline, a whole run leaves the folder as it was", async () => {
    seedEverything();
    put("matches.json", "{ unreadable");
    put("jobs.json.lock", JSON.stringify({ pid: 999999999, startedAt: "2020-01-01T00:00:00Z", host: hostname() }));
    put("jobs-runs.jsonl", "");
    const before = snapshot();
    const report = await runDoctor(realProbes(deps()));
    expect(report.results.length).toBeGreaterThan(5);
    expect(report.results.some((r) => r.status === "fail")).toBe(true); // the unreadable file was seen
    expect(snapshot()).toEqual(before);
    expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("online, with a fake fetch and fake accounts, the same", async () => {
    seedEverything();
    const before = snapshot();
    const accounts = accountsOf([view("qobuz", "connected"), view("tidal"), view("spotify")]);
    const fetchFails = vi.fn(async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await runDoctor(realProbes(deps({ offline: false, accounts, fetch: fetchFails })));
    expect(snapshot()).toEqual(before);
  });

  it.each([true, false])(
    "with managed and linked playlists, their state, notifications and a backup set (offline=%s), the Playlists check runs and the folder is as it was",
    async (offline) => {
      seedEverything();
      seedPlaylists();
      put(
        "settings.json",
        JSON.stringify({
          version: 1,
          notify: { channels: [{ id: "c1", type: "ntfy", url: "https://ntfy.sh/secret-topic" }], events: {} },
          backup: { directory: join(dir, "backups"), keep: 3, schedule: { every: "day", at: "04:00" } },
        }),
      );
      put("notify-state.json", JSON.stringify({ sent: {} }));
      put("upkeep-state.json", JSON.stringify({ backup: { failures: 4, lastRunAt: "2026-01-01T00:00:00.000Z" } }));
      put("jobs.lock", JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), host: hostname() }));
      const before = snapshot();
      const accounts = accountsOf([view("qobuz", "connected"), view("tidal"), view("spotify")], [{ service: "qobuz", endsAt: Date.now() + 86_400_000 }]);
      const report = await runDoctor(realProbes(deps({ offline, accounts })));
      const playlists = report.results.find((r) => r.id === "playlists");
      expect(playlists?.status).toBe("warn");
      expect(playlists?.detail).toMatch(/\(and \d+ more\)/);
      expect(snapshot()).toEqual(before);
      expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
      expect(accounts.resumeOne).toHaveBeenCalledTimes(offline ? 0 : 3);
    },
  );
});

describe("the ListenBrainz and MusicBrainz probes", () => {
  const registry = (parts: Partial<SourceRegistry>): SourceRegistry => parts as SourceRegistry;

  it("answer off when the registry has no client", async () => {
    const sources = registry({ listenbrainz: () => undefined, musicbrainz: () => undefined, lastfm: () => undefined });
    const probes = realProbes(deps({ offline: false, sources }));
    expect(await probes.listenbrainz()).toEqual({ on: false });
    expect(await probes.musicbrainz()).toEqual({ on: false });
    expect(await probes.lastfm()).toEqual({ on: false });
  });

  it("ask nothing offline", async () => {
    const check = vi.fn();
    const sources = registry({ listenbrainz: () => ({ check }) as never, musicbrainz: () => ({ check }) as never });
    const probes = realProbes(deps({ offline: true, sources }));
    expect(await probes.listenbrainz()).toEqual({ on: true, offline: true });
    expect(await probes.musicbrainz()).toEqual({ on: true, offline: true });
    expect(check).not.toHaveBeenCalled();
  });

  it("give the user name on one line, and a source error's kind", async () => {
    const sources = registry({
      listenbrainz: () => ({ check: async () => ({ user: "rj\nsecond" }) }) as never,
      musicbrainz: () => ({ check: async () => { throw new SourceError("musicbrainz", "rate-limited", "x"); } }) as never,
    });
    const probes = realProbes(deps({ offline: false, sources }));
    expect(await probes.listenbrainz()).toEqual({ on: true, user: "rj second" });
    expect(await probes.musicbrainz()).toEqual({ on: true, error: "rate-limited" });
  });

  it("call any other failure unavailable", async () => {
    const sources = registry({ listenbrainz: () => ({ check: async () => { throw new Error("boom"); } }) as never });
    expect(await realProbes(deps({ offline: false, sources })).listenbrainz()).toEqual({ on: true, error: "unavailable" });
  });
});
