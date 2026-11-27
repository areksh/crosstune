/**
 * The doctor's accounts over the real stores in a temp folder, with a real
 * `Accounts` and the real connectors. The seam is the one the connectors take:
 * `fetchImpl` (and `now` for the OAuth clock), injected through `buildConnectors`.
 */

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountStore } from "../accounts/accounts.js";
import { fileAccountStore, fileTokenVault } from "./account-store.js";
import { saveCredentials } from "./bundle-store.js";
import { buildConnectors } from "./connectors.js";
import { runDoctor } from "./doctor.js";
import { doctorAccounts, readOnlyAccountStore } from "./doctor-accounts.js";
import { realProbes } from "./doctor-probes.js";
import { fileCredentialStore } from "./init.js";
import { fileTokenStore } from "./session.js";
import { saveToken } from "./session-store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "crosstune-doctor-accounts-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const NOW = Date.parse("2026-11-27T12:00:00Z");

/** Every file under the folder, with its modification time and bytes (rewriting identical bytes still shows). */
function contents(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (sub: string): void => {
    for (const entry of readdirSync(join(dir, sub), { withFileTypes: true })) {
      const rel = join(sub, entry.name);
      if (entry.isDirectory()) {
        walk(rel);
      } else {
        out[rel] = `${statSync(join(dir, rel)).mtimeMs}|${readFileSync(join(dir, rel), "utf8")}`;
      }
    }
  };
  walk(".");
  return out;
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const qobuzLogin = { user_auth_token: "T2", user: { id: 8, display_name: "Arek", credential: { parameters: { a: 1 } } } };
const tidalMe = { data: { id: "42", type: "users", attributes: { firstName: "Arek", lastName: "S", country: "PL" } } };

/** Real stores over `dir`; the doctor's accounts over them; the real probes. */
function probesOver(fetchImpl: typeof fetch, serviceLimitMs?: number) {
  const store = fileAccountStore(dir);
  const accounts = doctorAccounts({
    store,
    credentials: fileCredentialStore(join(dir, "bundle.json")),
    tokens: fileTokenStore(join(dir, "session.json")),
    vault: (service) => fileTokenVault(service, dir),
    connectors: (parts) => buildConnectors(parts, { logger: { debug: () => {} }, fetchImpl, now: () => NOW }),
  });
  return realProbes({ dir, offline: false, accounts, fetch: fetchImpl, now: () => new Date(NOW), webDir: dir, ...(serviceLimitMs !== undefined && { serviceLimitMs }) });
}

/** The accounts probe's answers, by service. */
async function answers(fetchImpl: typeof fetch, serviceLimitMs?: number) {
  return Object.fromEntries((await probesOver(fetchImpl, serviceLimitMs).accounts()).map((a) => [a.service, a]));
}

/** Make every seeded file old, so a rewrite is seen in its time. */
function age(): void {
  const old = new Date("2020-01-01T00:00:00Z");
  for (const name of Object.keys(contents())) {
    utimesSync(join(dir, name), old, old);
  }
}

const bytes = (files: Record<string, string>, name: string): string | undefined => files[name]?.split("|").slice(1).join("|");

/** Qobuz: a saved session, the bundle cached, the account known as the login will say. */
function seedQobuz(): void {
  saveToken("T1", join(dir, "session.json"));
  saveCredentials({ appId: "1", secret: "s" }, join(dir, "bundle.json"));
  fileAccountStore(dir).saveAccount("qobuz", { id: "qobuz:8" as never, displayName: "Arek", since: 1 });
}

function seedTidal(expiresAt: number): void {
  fileAccountStore(dir).saveClientId("tidal", "app-id");
  fileAccountStore(dir).saveAccount("tidal", { id: "tidal:42" as never, displayName: "Arek S", since: 1 });
  mkdirSync(join(dir, "sessions"), { recursive: true });
  writeFileSync(join(dir, "sessions", "tidal.json"), JSON.stringify({ accessToken: "old", refreshToken: "r1", expiresAt, authorisedAt: 1, scopes: [] }));
}

const route = (handlers: Record<string, (init?: RequestInit) => Response | Promise<Response>>) =>
  vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const key = Object.keys(handlers).find((k) => url.includes(k));
    if (key === undefined) {
      throw new Error(`unexpected request to ${url}`);
    }
    return handlers[key]!(init);
  }) as unknown as typeof fetch;

describe("readOnlyAccountStore", () => {
  it("reads through and writes nothing", () => {
    const real = { account: vi.fn(() => undefined), clientId: vi.fn(() => "id"), saveAccount: vi.fn(), removeAccount: vi.fn(), saveClientId: vi.fn() } satisfies AccountStore;
    const store = readOnlyAccountStore(real);
    expect(store.clientId("tidal")).toBe("id");
    store.account("tidal");
    store.saveAccount("tidal", { id: "tidal:1" as never, displayName: "x", since: 1 });
    store.removeAccount("tidal");
    store.saveClientId("tidal", "z");
    expect(real.account).toHaveBeenCalledTimes(1);
    expect(real.saveAccount).not.toHaveBeenCalled();
    expect(real.removeAccount).not.toHaveBeenCalled();
    expect(real.saveClientId).not.toHaveBeenCalled();
  });
});

describe("the parts the doctor's connectors get", () => {
  // Closest level for the bundle cache's save and clear: reaching them needs a whole fake web player.
  it("reads through; saves and clears nothing; drops no tokens; hands over the real vault", () => {
    const credentials = { load: vi.fn(() => ({ appId: "1", secret: "s" })), save: vi.fn(), clear: vi.fn() };
    const tokens = { load: vi.fn(() => "T"), save: vi.fn(), clear: vi.fn() };
    const vault = vi.fn();
    let seen!: Parameters<Parameters<typeof doctorAccounts>[0]["connectors"]>[0];
    doctorAccounts({
      store: fileAccountStore(dir),
      credentials,
      tokens,
      vault: vault as never,
      connectors: (parts) => {
        seen = parts;
        return [];
      },
    });
    expect(seen.credentials.load()).toEqual({ appId: "1", secret: "s" });
    seen.credentials.save({ appId: "2", secret: "x" });
    seen.credentials.clear();
    expect(seen.tokens.load()).toBe("T");
    seen.tokens.save("U");
    seen.tokens.clear();
    seen.dropTokens("tidal");
    expect([credentials.save, credentials.clear, tokens.save, tokens.clear].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
    expect(seen.vault).toBe(vault);
  });
});

describe("the doctor's accounts, over real stores", () => {
  it("Qobuz resumes: connected, the folder byte-identical, no lock or temporary file", async () => {
    seedQobuz();
    age();
    const before = contents();
    const found = await answers(route({ "user/login": () => json(qobuzLogin) }));
    expect(found["qobuz"]).toMatchObject({ status: "connected" });
    expect(contents()).toEqual(before);
    expect(Object.keys(contents()).filter((n) => /\.(lock|tmp)$/.test(n))).toEqual([]);
  });

  it("Qobuz rejects the token: expired, and session.json is still there with the same bytes", async () => {
    seedQobuz();
    age();
    const before = contents();
    const found = await answers(route({ "user/login": () => json({ message: "no" }, 401) }));
    expect(found["qobuz"]).toMatchObject({ status: "expired" });
    expect(contents()).toEqual(before);
    expect(contents()["session.json"]).toBeDefined();
  });

  it("a network failure: unreachable, nothing changed", async () => {
    seedQobuz();
    age();
    const before = contents();
    const found = await answers(route({ "user/login": () => Promise.reject(new TypeError("fetch failed")) as never }));
    expect(found["qobuz"]).toMatchObject({ status: "unreachable" });
    expect(contents()).toEqual(before);
  });

  it("a broken bundle with the cache present: the cache is untouched", async () => {
    seedQobuz();
    age();
    const before = contents();
    const failing = route({ "play.qobuz.com": () => new Response("down", { status: 500 }), "user/login": () => json({ message: "x" }, 503) });
    const found = await answers(failing);
    expect(found["qobuz"]?.status).not.toBe("connected");
    expect(contents()["bundle.json"]).toBe(before["bundle.json"]);
    expect(contents()).toEqual(before);
  });

  it("a broken bundle with no cache writes no cache", async () => {
    saveToken("T1", join(dir, "session.json"));
    age();
    const before = contents();
    const found = await answers(route({ "play.qobuz.com": () => new Response("down", { status: 500 }) }));
    expect(found["qobuz"]).toMatchObject({ status: "unreachable" });
    expect(contents()).toEqual(before);
  });

  it("OAuth, access token still valid: connected, nothing changed", async () => {
    seedTidal(NOW + 3_600_000);
    age();
    const before = contents();
    const found = await answers(route({ "/users/me": () => json(tidalMe) }));
    expect(found["tidal"]).toMatchObject({ status: "connected" });
    expect(contents()).toEqual(before);
  });

  it("OAuth, access token run out and the refresh succeeds: only that session file changes", async () => {
    seedTidal(NOW - 1000);
    age();
    const before = contents();
    const found = await answers(
      route({
        "oauth2/token": () => json({ access_token: "new", refresh_token: "r2", expires_in: 3600 }),
        "/users/me": () => json(tidalMe),
      }),
    );
    expect(found["tidal"]).toMatchObject({ status: "connected" });
    const after = contents();
    const changed = Object.keys({ ...before, ...after }).filter((name) => before[name] !== after[name]);
    expect(changed).toEqual([join("sessions", "tidal.json")]);
    expect(JSON.parse(bytes(after, join("sessions", "tidal.json"))!)).toMatchObject({ accessToken: "new", refreshToken: "r2", authorisedAt: 1 });
    expect(after["accounts.json"]).toBe(before["accounts.json"]);
  });

  it("a service that hangs is that service's alone: the others are reported, nothing changed", async () => {
    seedQobuz();
    seedTidal(NOW - 1000);
    age();
    const before = contents();
    let fail!: (error: Error) => void;
    const hung = new Promise<Response>((_, reject) => {
      fail = reject;
    });
    const found = await answers(route({ "user/login": () => json(qobuzLogin), "oauth2/token": () => hung }), 50);
    expect(found["qobuz"]).toMatchObject({ status: "connected", saved: true });
    expect(found["tidal"]).toMatchObject({ status: "unchecked", saved: true, problem: "no answer within 1 second" });
    // The refresh still under way holds its own lock (the one thing the doctor may take); once it ends, nothing is left.
    expect(Object.keys(contents())).toContain(join("sessions", "tidal.json.lock"));
    fail(new TypeError("fetch failed"));
    await vi.waitFor(() => expect(contents()).toEqual(before));
  });

  it("a whole run with managed and linked playlists, their state and a backup set changes nothing", async () => {
    seedQobuz();
    seedTidal(NOW + 3_600_000);
    const job = { id: "a1b2c3d4", name: "Fresh", createdAt: "2026-11-02T10:00:00.000Z", kind: "managed-playlist", schedule: { every: "day" }, recipe: { type: "new-releases", artists: { type: "favourites" }, window: { type: "last-days", days: 30 } } };
    writeFileSync(join(dir, "jobs.json"), JSON.stringify({ version: 3, jobs: [job, { id: "zzzzzzzz" }] }));
    mkdirSync(join(dir, "jobs-state"));
    writeFileSync(join(dir, "jobs-state", "a1b2c3d4.json"), JSON.stringify({ version: 3, consecutiveFailures: 4, suggestions: [] }));
    writeFileSync(join(dir, "links.json"), JSON.stringify({ version: 1, links: [{ id: "0000abcd", name: "Both", copies: { qobuz: "qobuz:1", tidal: "tidal:2" } }] }));
    mkdirSync(join(dir, "links-state"));
    writeFileSync(join(dir, "links-state", "0000abcd.json"), JSON.stringify({ conflicts: [{}] }));
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1, backup: { directory: join(dir, "backups"), keep: 3, schedule: { every: "day", at: "04:00" } } }));
    writeFileSync(join(dir, "upkeep-state.json"), JSON.stringify({ backup: { failures: 3 } }));
    age();
    const before = contents();
    const report = await runDoctor(
      probesOver(route({ "user/login": () => json(qobuzLogin), "/users/me": () => json(tidalMe), "play.qobuz.com": () => new Response("down", { status: 500 }) })),
    );
    expect(report.results.find((r) => r.id === "playlists")?.status).toBe("warn");
    expect(report.results.find((r) => r.id === "file-jobs.json")?.status).toBe("warn");
    expect(contents()).toEqual(before);
    expect(Object.keys(contents()).filter((n) => /\.(lock|tmp)$/.test(n))).toEqual([]);
  });

  it("OAuth refresh answered invalid_grant: expired, the session file kept as it was", async () => {
    seedTidal(NOW - 1000);
    age();
    const before = contents();
    const found = await answers(route({ "oauth2/token": () => json({ error: "invalid_grant" }, 400) }));
    expect(found["tidal"]).toMatchObject({ status: "expired" });
    expect(contents()).toEqual(before);
  });
});
