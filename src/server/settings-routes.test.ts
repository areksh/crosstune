import { describe, expect, it } from "vitest";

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
    });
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

  it.each([[{}], [{ artists: [] }], [{ artists: [1] }], [{ artists: Array(501).fill("a") }]])(
    "POST never refuses %j",
    async (body) => {
      const res = await settingsRoutes(post("/api/settings/never", body), new MemorySettings());
      expect(res).toEqual({ status: 400, body: { error: "artists must be a list of 1 to 500 names" } });
    },
  );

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
