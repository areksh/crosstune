import { describe, expect, it, vi } from "vitest";

import type { LastfmStore } from "../cli/lastfm-store.js";
import type { LastfmClient } from "../lastfm/client.js";
import { LastfmError } from "../lastfm/parse.js";
import type { LastfmConfig } from "../lastfm/settings.js";
import { lastfmRoutes, type LastfmDeps } from "./lastfm-routes.js";
import type { ApiRequest } from "./router.js";

const KEY = "0123456789abcdef0123456789abcdef";

function setup(saved: LastfmConfig | undefined, check: () => Promise<{ username: string; playcount: number }>) {
  let held = saved;
  const write = vi.fn((config: LastfmConfig | undefined) => {
    held = config;
  });
  const store: LastfmStore = { read: () => held, write };
  const client = { check: vi.fn(check) } as unknown as LastfmClient;
  const clearCache = vi.fn();
  const deps: LastfmDeps = { store, client: () => (held === undefined ? undefined : client), clientFor: () => client, clearCache };
  const call = (method: string, path: string, body?: unknown) => lastfmRoutes({ method, path, headers: {}, body } as ApiRequest, deps);
  return { write, clearCache, call, client };
}

describe("lastfm routes", () => {
  it("checks a new key before saving it", async () => {
    const { call, write } = setup(undefined, async () => {
      throw new LastfmError("bad-key", "Last.fm refused the API key.");
    });
    const res = await call("PUT", "/api/lastfm", { username: "rj", apiKey: KEY });
    expect(res?.status).toBe(400);
    expect(res?.body).toMatchObject({ kind: "bad-key" });
    expect(write).not.toHaveBeenCalled();
  });

  it("answers 502 when Last.fm is down and saves nothing", async () => {
    const { call, write } = setup(undefined, async () => {
      throw new LastfmError("unavailable", "Last.fm is not answering just now.");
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
    expect(clearCache).toHaveBeenCalled();
  });

  it("clears the cache", async () => {
    const { call, clearCache } = setup(undefined, async () => ({ username: "rj", playcount: 1 }));
    expect((await call("POST", "/api/lastfm/clear-cache"))?.status).toBe(200);
    expect(clearCache).toHaveBeenCalled();
  });

  it("check when off is 409", async () => {
    const { call } = setup(undefined, async () => ({ username: "rj", playcount: 1 }));
    expect((await call("POST", "/api/lastfm/check"))?.status).toBe(409);
  });

  it("check answers the user and plays, or the mapped error", async () => {
    const ok = setup({ username: "rj", apiKey: KEY }, async () => ({ username: "rj", playcount: 7 }));
    expect((await ok.call("POST", "/api/lastfm/check"))?.body).toEqual({ username: "rj", playcount: 7 });
    const limited = setup({ username: "rj", apiKey: KEY }, async () => {
      throw new LastfmError("rate-limited", "Last.fm asked us to slow down.");
    });
    expect((await limited.call("POST", "/api/lastfm/check"))?.status).toBe(429);
  });
});
