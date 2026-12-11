import { describe, expect, it, vi } from "vitest";

import type { SectionStore, SourceRegistry } from "../cli/source-store.js";
import type { LastfmClient } from "../lastfm/client.js";
import { SourceError, sourceError } from "../sources/errors.js";
import type { LastfmConfig } from "../lastfm/settings.js";
import { lastfmRoutes } from "./lastfm-routes.js";
import type { SourceDeps } from "./source-routes.js";
import type { ApiRequest } from "./router.js";

const KEY = "0123456789abcdef0123456789abcdef";

function setup(saved: LastfmConfig | undefined, check: () => Promise<{ username: string; playcount: number }>) {
  let held = saved;
  const write = vi.fn((config: LastfmConfig | undefined) => {
    held = config;
  });
  const store: SectionStore<LastfmConfig> = { read: () => held, write };
  const client = { check: vi.fn(check) } as unknown as LastfmClient;
  const clearCache = vi.fn();
  const registry = { lastfm: () => (held === undefined ? undefined : client), lastfmFor: () => client, clearCache } as unknown as SourceRegistry;
  const deps: SourceDeps = { registry, stores: { lastfm: store } as SourceDeps["stores"] };
  const call = (method: string, path: string, body?: unknown) => lastfmRoutes({ method, path, headers: {}, body } as ApiRequest, deps);
  return { write, clearCache, call, client };
}

describe("lastfm routes", () => {
  it("checks a new key before saving it", async () => {
    const { call, write } = setup(undefined, async () => {
      throw sourceError("lastfm", "bad-credentials");
    });
    const res = await call("PUT", "/api/lastfm", { username: "rj", apiKey: KEY });
    expect(res?.status).toBe(400);
    expect(res?.body).toMatchObject({ kind: "bad-credentials" });
    expect(write).not.toHaveBeenCalled();
  });

  it("answers 502 when Last.fm is down and saves nothing", async () => {
    const { call, write } = setup(undefined, async () => {
      throw sourceError("lastfm", "unavailable");
    });
    expect((await call("PUT", "/api/lastfm", { username: "rj", apiKey: KEY }))?.status).toBe(502);
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses a malformed pair with 400", async () => {
    const { call, write } = setup(undefined, async () => ({ username: "rj", playcount: 1 }));
    const res = await call("PUT", "/api/lastfm", { username: "rj", apiKey: "short" });
    expect(res?.status).toBe(400);
    expect(JSON.stringify(res?.body)).not.toContain("short");
    expect(write).not.toHaveBeenCalled();
  });

  it("saves a key that works and never answers with it", async () => {
    const { call, write } = setup(undefined, async () => ({ username: "rj", playcount: 42 }));
    const res = await call("PUT", "/api/lastfm", { username: "rj", apiKey: KEY });
    expect(res?.status).toBe(200);
    expect(write).toHaveBeenCalledWith({ username: "rj", apiKey: KEY });
    expect(res?.body).toEqual({ on: true, username: "rj", keyEnds: "cdef", playcount: 42 });
    expect(JSON.stringify(res?.body)).not.toMatch(/[0-9a-f]{32}/);
    const got = await call("GET", "/api/lastfm");
    expect(JSON.stringify(got?.body)).not.toMatch(/[0-9a-f]{32}/);
  });

  it("turning off removes the section and clears the cache", async () => {
    const { call, write, clearCache } = setup({ username: "rj", apiKey: KEY }, async () => ({ username: "rj", playcount: 1 }));
    const res = await call("POST", "/api/lastfm/off");
    expect(res?.body).toEqual({ on: false });
    expect(write).toHaveBeenCalledWith(undefined);
    expect(clearCache).toHaveBeenCalledWith("lastfm");
  });

  it("clears the cache", async () => {
    const { call, clearCache } = setup(undefined, async () => ({ username: "rj", playcount: 1 }));
    expect((await call("POST", "/api/lastfm/clear-cache"))?.status).toBe(200);
    expect(clearCache).toHaveBeenCalledWith("lastfm");
  });

  it("check when off is 409", async () => {
    const { call } = setup(undefined, async () => ({ username: "rj", playcount: 1 }));
    expect((await call("POST", "/api/lastfm/check"))?.status).toBe(409);
  });

  it("check answers the user and plays, or the mapped error", async () => {
    const ok = setup({ username: "rj", apiKey: KEY }, async () => ({ username: "rj", playcount: 7 }));
    expect((await ok.call("POST", "/api/lastfm/check"))?.body).toEqual({ username: "rj", playcount: 7 });
    const limited = setup({ username: "rj", apiKey: KEY }, async () => {
      throw sourceError("lastfm", "rate-limited");
    });
    expect((await limited.call("POST", "/api/lastfm/check"))?.status).toBe(429);
  });
});
