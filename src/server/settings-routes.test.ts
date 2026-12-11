import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { fileSettings } from "../cli/settings-store.js";
import { neverSpec } from "../features/never-list.js";
import { removalsOf, removedArtists, resolveRemoveArtists } from "../features/playlist-manager.js";
import { artistExclusion, compileTrackFilter } from "../features/track-filter.js";
import { qid } from "../services/ids.test-support.js";
import { SettingsFileError } from "../settings/model.js";
import type { ApiRequest } from "./router.js";
import { settingsRoutes } from "./settings-routes.js";
import { MemorySettings, neverArtists } from "./settings-store.test-support.js";

const req = (method: string, path: string, body?: unknown): ApiRequest => ({ method, path, headers: {}, body });
const put = (body: unknown) => req("PUT", "/api/settings", body);
const post = (path: string, body: unknown) => req("POST", path, body);

describe("settings routes", () => {
  it("GET answers the settings and their problems", async () => {
    const store = neverArtists("A");
    store.problems = ["never.tracks: bad"];
    const res = await settingsRoutes(req("GET", "/api/settings"), store);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(store.read());
  });

  it("PUT changes only what it names", async () => {
    const store = neverArtists("A");
    const res = await settingsRoutes(put({ offerNeverAfterRemove: false }), store);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ problems: [] });
    expect(store.read().settings).toEqual({
      never: { artists: ["A"], tracks: [], albums: [] },
      offerNeverAfterRemove: false,
      neverInManaged: false,
      defaults: { keep: [], publicPlaylists: false, fitMinutes: null, service: null, similarFrom: "service", suggestFrom: "lastfm", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null },
    });
  });

  it("PUT passes defaults through and answers them", async () => {
    const store = neverArtists("A");
    const res = await settingsRoutes(put({ defaults: { keep: ["first-added", "highest-quality"], fitMinutes: 60 } }), store);
    expect(res.status).toBe(200);
    const want = { keep: ["first-added", "highest-quality"], publicPlaylists: false, fitMinutes: 60, service: null, similarFrom: "service", suggestFrom: "lastfm", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null };
    expect(res.body).toMatchObject({ settings: { defaults: want }, problems: [] });
    expect(store.read().settings.defaults).toEqual(want);
    expect(store.read().settings.never.artists).toEqual(["A"]);
  });

  it("PUT refuses a bad default with its message and changes nothing", async () => {
    const store = neverArtists("A");
    const res = await settingsRoutes(put({ defaults: { fitMinutes: 5000 } }), store);
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toBe("defaults.fitMinutes must be a whole number from 1 to 1440, or null");
    expect(store.read().settings.defaults.fitMinutes).toBeNull();
  });

  it("PUT refuses a bad pattern and changes nothing", async () => {
    const store = neverArtists("A");
    const res = await settingsRoutes(put({ never: { tracks: ["/(oops/"] } }), store);
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toMatch(/Invalid exclude pattern/);
    expect(store.read().settings.never).toEqual({ artists: ["A"], tracks: [], albums: [] });
  });

  it("POST never adds names as terms that match only them", async () => {
    const store = new MemorySettings();
    const res = await settingsRoutes(post("/api/settings/never", { artists: ["Drake", "/weird/", "drake"] }), store);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ added: ["Drake", "/^\\/weird\\/$/"] });
    expect(store.read().settings.never.artists).toEqual(["Drake", "/^\\/weird\\/$/"]);
  });

  it("POST never skips artists the list already catches", async () => {
    const store = neverArtists("/^the /");
    const res = await settingsRoutes(post("/api/settings/never", { artists: ["The Cure"] }), store);
    expect(res.body).toMatchObject({ added: [] });
    expect(store.read().settings.never.artists).toEqual(["/^the /"]);
  });

  it("POST never adds patterns as they are, after the names' terms", async () => {
    const store = neverArtists("/^a /");
    const res = await settingsRoutes(
      post("/api/settings/never", { artists: ["Drake"], patterns: ["/^the /", "/^a /", "/^the /"] }),
      store,
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ added: ["Drake", "/^the /"] });
    expect(store.read().settings.never.artists).toEqual(["/^a /", "Drake", "/^the /"]);
  });

  it("POST never takes a name that starts with / as a name matching only that artist", async () => {
    const store = new MemorySettings();
    const res = await settingsRoutes(post("/api/settings/never", { artists: ["/foo", "Air"] }), store);
    expect(res.status).toBe(200);
    const filter = compileTrackFilter(neverSpec(store.read().settings.never));
    expect(artistExclusion("/foo", filter)).toBeDefined();
    expect(artistExclusion("/foobar", filter)).toBeUndefined();
    expect(artistExclusion("foo", filter)).toBeUndefined();
  });

  it("POST never takes patterns alone", async () => {
    const store = new MemorySettings();
    const res = await settingsRoutes(post("/api/settings/never", { patterns: ["/^the /"] }), store);
    expect(res.body).toMatchObject({ added: ["/^the /"] });
  });

  it.each([
    [["/(/"], /Invalid exclude pattern/],
    [["the"], /"the" is not a \/pattern\//],
  ])("POST never refuses the pattern %j and adds nothing", async (patterns, message) => {
    const store = new MemorySettings();
    const res = await settingsRoutes(post("/api/settings/never", { artists: ["Drake"], patterns }), store);
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toMatch(message);
    expect(store.read().settings.never.artists).toEqual([]);
  });

  it.each([
    ["nothing", {}],
    ["empty artists", { artists: [] }],
    ["empty patterns", { patterns: [] }],
    ["both empty", { artists: [], patterns: [] }],
    ["an artist that is not text", { artists: [1] }],
    ["a pattern that is not text", { patterns: [1] }],
    ["artists that are not a list", { artists: "Drake" }],
    ["patterns that are not a list", { artists: ["a"], patterns: "/a/" }],
    ["501 artists", { artists: Array(501).fill("a") }],
    ["501 entries in all", { artists: Array(300).fill("a"), patterns: Array(201).fill("/a/") }],
  ])("POST never refuses %s", async (_label, body) => {
    const res = await settingsRoutes(post("/api/settings/never", body), new MemorySettings());
    expect(res).toEqual({ status: 400, body: { error: "artists and patterns must be lists of 1 to 500 entries in total" } });
  });

  it("POST never and PUT answer the problems the write dropped", async () => {
    for (const request of [put({ neverInManaged: true }), post("/api/settings/never", { artists: ["Air"] })]) {
      const store = neverArtists("A");
      store.problems = ["never.tracks: bad"];
      const res = await settingsRoutes(request, store);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ problems: ["never.tracks: bad"] });
    }
  });

  it("POST never refuses an artist past the limit, and adds nothing", async () => {
    const store = neverArtists(...Array.from({ length: 2000 }, (_, i) => `artist ${i}`));
    const res = await settingsRoutes(post("/api/settings/never", { artists: ["one more"] }), store);
    expect(res).toEqual({ status: 400, body: { error: "never.artists may hold at most 2000 terms" } });
    expect(store.read().settings.never.artists).toHaveLength(2000);
  });

  it("after Remove artists with the line /^the /, the term added leaves out The Cure", async () => {
    const client = {
      searchArtists: async () => [],
      getArtist: async () => ({ id: qid(1), name: "?" }),
      getPlaylistTracks: async () => [{ id: qid(1), title: "Lovesong", artist: "The Cure", playlistTrackId: qid(101) }],
    };
    const plan = await resolveRemoveArtists(client as never, [{ id: qid(9), name: "Mix" }], ["/^the /"]);
    const removed = removedArtists(plan, removalsOf(plan, false));
    const store = new MemorySettings();
    await settingsRoutes(post("/api/settings/never", { artists: removed.names, patterns: removed.patterns }), store);
    const filter = compileTrackFilter(neverSpec(store.read().settings.never));
    expect(artistExclusion("The Cure", filter)).toBeDefined();
  });

  it("PUT with neverBase keeps an artist another writer added meanwhile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crosstune-settings-route-"));
    try {
      const store = fileSettings(dir);
      store.update((s) => ({ ...s, never: { ...s.never, artists: ["A"] } }));
      // The page loads ["A"]; then another writer adds "B".
      store.update((s) => ({ ...s, never: { ...s.never, artists: [...s.never.artists, "B"] } }));
      const res = await settingsRoutes(put({ never: { artists: ["A", "C"] }, neverBase: { artists: ["A"] } }), store);
      expect(res.status).toBe(200);
      expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).never.artists).toEqual(["A", "C", "B"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lets a file that cannot be read propagate for the router to answer", async () => {
    const store = new MemorySettings();
    store.failWith = new SettingsFileError("settings.json is not valid JSON");
    await expect(settingsRoutes(req("GET", "/api/settings"), store)).rejects.toBeInstanceOf(SettingsFileError);
    await expect(settingsRoutes(put({}), store)).rejects.toBeInstanceOf(SettingsFileError);
  });

  it("answers 404 for another method or path", async () => {
    const store = new MemorySettings();
    expect((await settingsRoutes(req("DELETE", "/api/settings"), store)).status).toBe(404);
    expect((await settingsRoutes(req("GET", "/api/settings/never"), store)).status).toBe(404);
    expect((await settingsRoutes(req("GET", "/api/settings/other"), store)).status).toBe(404);
  });
});
