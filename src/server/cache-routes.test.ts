import { describe, expect, it, vi } from "vitest";

import { applyCacheChange, readCacheSettings, type CacheSettings } from "../settings/cache.js";
import { cacheRoutes, type CacheDeps } from "./cache-routes.js";
import { handleApi } from "./router.js";

function setup() {
  let settings: CacheSettings = readCacheSettings(undefined);
  const deps: CacheDeps = {
    settings: { read: () => settings, update: (change) => (settings = applyCacheChange(settings, change)) },
    size: () => 1_234,
    clear: vi.fn(),
  };
  const call = (method: string, path: string, body?: unknown) => cacheRoutes({ method, path, headers: {}, body } as never, deps);
  return { deps, call };
}

describe("cache routes", () => {
  it("show each kind with its time and default, the size and the limit", async () => {
    const { call } = setup();
    const res = await call("GET", "/api/cache");
    expect(res?.status).toBe(200);
    const body = res?.body as { kinds: Array<{ kind: string; label: string; days: number; defaultDays: number }>; playlists: boolean; maxMegabytes: number; sizeBytes: number };
    expect(body.kinds[0]).toEqual({ kind: "track", label: "Song details", days: 30, defaultDays: 30 });
    expect(body).toMatchObject({ playlists: true, maxMegabytes: 200, sizeBytes: 1_234 });
  });

  it("change times, and refuse what cannot be taken", async () => {
    const { call } = setup();
    const res = await call("PUT", "/api/cache", { days: { track: 7 } });
    expect((res?.body as { kinds: Array<{ days: number }> }).kinds[0]?.days).toBe(7);
    const bad = await call("PUT", "/api/cache", { days: { track: 1.5 } });
    expect(bad).toEqual({ status: 400, body: { error: "Song details: whole days from 0 to 365" } });
  });

  it("go back to the defaults", async () => {
    const { call } = setup();
    await call("PUT", "/api/cache", { days: { track: 7 }, playlists: false });
    const res = await call("POST", "/api/cache/reset");
    expect(res?.body).toMatchObject({ playlists: true });
    expect((res?.body as { kinds: Array<{ days: number }> }).kinds[0]?.days).toBe(30);
  });

  it("clear one kind, the saved playlists, or everything", async () => {
    const { call, deps } = setup();
    expect((await call("POST", "/api/cache/clear", { kind: "track" }))?.status).toBe(200);
    expect((await call("POST", "/api/cache/clear", { kind: "playlists" }))?.status).toBe(200);
    expect((await call("POST", "/api/cache/clear", {}))?.status).toBe(200);
    expect(deps.clear).toHaveBeenNthCalledWith(1, "track");
    expect(deps.clear).toHaveBeenNthCalledWith(2, "playlists");
    expect(deps.clear).toHaveBeenNthCalledWith(3, undefined);
    expect((await call("POST", "/api/cache/clear", { kind: "nope" }))?.status).toBe(400);
  });

  it("leave other paths alone", async () => {
    const { call } = setup();
    expect(await call("GET", "/api/cache/other")).toBeUndefined();
  });
});

describe("the cache routes in the router", () => {
  it("answer the Settings page, which names every service", async () => {
    const { deps } = setup();
    const res = await handleApi(
      {
        method: "GET",
        path: "/api/cache",
        headers: { host: "127.0.0.1:4321", origin: "http://127.0.0.1:4321", nonce: "n", service: "all" },
        body: undefined,
      },
      { service: {} as never, session: { displayName: "A", subscriptionLabel: "S" }, nonce: "n", port: 4321, cache: deps },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sizeBytes: 1_234 });
  });
});
