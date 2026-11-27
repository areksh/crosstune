import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as net from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountView } from "../accounts/accounts.js";
import { runDoctor } from "./doctor.js";
import { judgeFile, KEPT_FILES, realProbes, type ProbeDeps } from "./doctor-probes.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "crosstune-doctor-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const view = (service: string, status: AccountView["status"] = "signed-out", extra: Partial<AccountView> = {}): AccountView =>
  ({ service, label: service, status, needsClientId: false, endsSoon: false, ...extra }) as AccountView;

function accountsOf(views: AccountView[], ends: { service: string; endsAt: number }[] = []) {
  return {
    resume: vi.fn(async () => {}),
    view: vi.fn(() => views),
    signInEnds: vi.fn(() => ends),
  } as unknown as ProbeDeps["accounts"] & { resume: ReturnType<typeof vi.fn>; view: ReturnType<typeof vi.fn> };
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

/** Every kept file, sound. */
function seedEverything(): void {
  put("session.json", '{"userAuthToken":"abc"}');
  put("sessions/tidal.json", '{"accessToken":"x","expiresAt":1}');
  put("accounts.json", '{"version":1,"accounts":{},"clientIds":{}}');
  put("settings.json", '{"version":1}');
  put("jobs.json", '{"version":3,"jobs":[]}');
  put("jobs-state/0000abcd.json", "{}");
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
    expect(secret).toEqual(["accounts.json", "session.json", "settings.json"]);
    expect(KEPT_FILES.map((f) => f.name)).toEqual(expect.arrayContaining(["jobs.json", "history.jsonl", "last-pass.json", "bundle.json"]));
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

  it("covers the files kept in sub-folders", async () => {
    put("sessions/spotify.json", "{ no");
    put("jobs-state/0000abcd.json", "{}");
    const files = await realProbes(deps()).files();
    expect(files.find((f) => f.name === "sessions/spotify.json")).toMatchObject({ state: "unreadable", secret: true });
    expect(files.find((f) => f.name === "jobs-state/0000abcd.json")).toMatchObject({ state: "ok" });
  });

  it("uses the strict readers: a settings problem and an invalid job are reported", async () => {
    put("settings.json", '{"version":1,"never":"not a list"}');
    put("jobs.json", '{"version":3,"jobs":[{"id":"zzzzzzzz"}]}');
    const files = await realProbes(deps()).files();
    expect(files.find((f) => f.name === "settings.json")?.state).toBe("unreadable");
    const jobs = files.find((f) => f.name === "jobs.json");
    expect(jobs?.state).toBe("unreadable");
    expect(jobs?.problem).not.toContain(dir);
  });

  it("does not carry a path or the content into a problem", async () => {
    put("links.json", '{"links": 5}');
    const links = (await realProbes(deps()).files()).find((f) => f.name === "links.json");
    expect(links?.state).toBe("unreadable");
    expect(links?.problem ?? "").not.toContain(dir);
  });

  it("calls a file that is a folder unreadable", async () => {
    mkdirSync(join(dir, "matches.json"));
    expect((await realProbes(deps()).files()).find((f) => f.name === "matches.json")?.state).toBe("unreadable");
  });
});

describe("the config folder probe", () => {
  it("gives its path, mode and whether it can be written", async () => {
    chmodSync(dir, 0o700);
    expect(await realProbes(deps()).configDir()).toEqual({ path: dir, exists: true, mode: 0o700, writable: true });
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
  it("online: resumes once, then reports what the accounts say", async () => {
    const accounts = accountsOf(
      [view("qobuz", "connected"), view("tidal", "unreachable", { problem: "fetch failed at https://auth.tidal.com/v1/oauth2/token?code=zzz" }), view("spotify", "needs-client-id")],
      [{ service: "qobuz", endsAt: 5 }],
    );
    const answer = await realProbes(deps({ offline: false, accounts })).accounts();
    expect(accounts.resume).toHaveBeenCalledTimes(1);
    expect(answer).toEqual([
      { service: "qobuz", label: "qobuz", status: "connected", endsAt: 5 },
      expect.objectContaining({ service: "tidal", status: "unreachable", problem: expect.not.stringContaining("zzz") }),
      { service: "spotify", label: "spotify", status: "needs-client-id" },
    ]);
  });
  it("offline: never resumes; a saved sign-in is reported as saved, not verified", async () => {
    put("session.json", '{"userAuthToken":"abc"}');
    const accounts = accountsOf([view("qobuz"), view("tidal"), view("spotify")], [{ service: "qobuz", endsAt: 9 }]);
    const answer = await realProbes(deps({ accounts })).accounts();
    expect(accounts.resume).not.toHaveBeenCalled();
    expect(answer.find((a) => a.service === "qobuz")).toEqual({ service: "qobuz", label: "qobuz", status: "connected", verified: false, endsAt: 9 });
    expect(answer.find((a) => a.service === "tidal")).toEqual({ service: "tidal", label: "tidal", status: "signed-out" });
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
});
