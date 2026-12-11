import { describe, expect, it, vi } from "vitest";

import type { SectionStore, SourceRegistry } from "../cli/source-store.js";
import type { ListenbrainzClient } from "../listenbrainz/client.js";
import type { ListenbrainzConfig } from "../listenbrainz/settings.js";
import { sourceError } from "../sources/errors.js";
import { listenbrainzRoutes } from "./listenbrainz-routes.js";
import type { ApiRequest } from "./router.js";
import type { SourceDeps } from "./source-routes.js";

const TOKEN = "01234567-89ab-cdef-0123-456789abcdef";

function setup(saved: ListenbrainzConfig | undefined, check: () => Promise<{ user?: string }>) {
  let held = saved;
  const write = vi.fn((config: ListenbrainzConfig | undefined) => {
    held = config;
  });
  const store: SectionStore<ListenbrainzConfig> = { read: () => held, write };
  const client = { check: vi.fn(check) } as unknown as ListenbrainzClient & { check: ReturnType<typeof vi.fn> };
  const clearCache = vi.fn();
  const listenbrainzFor = vi.fn(() => client);
  const registry = { listenbrainz: () => (held === undefined ? undefined : client), listenbrainzFor, clearCache } as unknown as SourceRegistry;
  const deps = { registry, stores: { listenbrainz: store } } as unknown as SourceDeps;
  const bodies: unknown[] = [];
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await listenbrainzRoutes({ method, path, headers: {}, body } as ApiRequest, deps);
    bodies.push(res?.body);
    return res;
  };
  return { write, clearCache, call, client, listenbrainzFor, bodies };
}

describe("listenbrainz routes", () => {
  it("a token that is not valid is 400 bad-credentials and writes nothing", async () => {
    const { call, write } = setup(undefined, async () => {
      throw sourceError("listenbrainz", "bad-credentials");
    });
    const res = await call("PUT", "/api/listenbrainz", { token: TOKEN });
    expect(res?.status).toBe(400);
    expect(res?.body).toMatchObject({ kind: "bad-credentials" });
    expect(write).not.toHaveBeenCalled();
  });

  it("a token that works is stored with the user it names", async () => {
    const { call, write } = setup(undefined, async () => ({ user: "rj" }));
    const res = await call("PUT", "/api/listenbrainz", { token: TOKEN, user: "someone-else" });
    expect(write).toHaveBeenCalledWith({ token: TOKEN, user: "rj" });
    expect(res?.body).toEqual({ on: true, user: "rj", tokenEnds: "cdef" });
  });

  it("PUT {} stores {} without any request", async () => {
    const { call, write, client, listenbrainzFor } = setup(undefined, async () => ({}));
    const res = await call("PUT", "/api/listenbrainz", {});
    expect(res?.body).toEqual({ on: true });
    expect(write).toHaveBeenCalledWith({});
    expect(client.check).not.toHaveBeenCalled();
    expect(listenbrainzFor).not.toHaveBeenCalled();
  });

  it("PUT {} with a stored token and user leaves them", async () => {
    const { call, write, client } = setup({ token: TOKEN, user: "rj" }, async () => ({}));
    const res = await call("PUT", "/api/listenbrainz", {});
    expect(write).not.toHaveBeenCalled();
    expect(res?.body).toEqual({ on: true, user: "rj", tokenEnds: "cdef" });
    expect(client.check).not.toHaveBeenCalled();
  });

  it("a malformed token is 400 and never quoted", async () => {
    const { call, write } = setup(undefined, async () => ({}));
    const res = await call("PUT", "/api/listenbrainz", { token: "nope-nope" });
    expect(res?.status).toBe(400);
    expect(JSON.stringify(res?.body)).not.toContain("nope-nope");
    expect(write).not.toHaveBeenCalled();
  });

  it("check when off is 409 not-on; when on answers the user", async () => {
    expect((await setup(undefined, async () => ({})).call("POST", "/api/listenbrainz/check"))?.body).toEqual({
      error: "ListenBrainz is not turned on.",
      kind: "not-on",
    });
    const on = setup({ token: TOKEN }, async () => ({ user: "rj" }));
    expect((await on.call("POST", "/api/listenbrainz/check"))?.body).toEqual({ user: "rj" });
    const down = setup({}, async () => {
      throw sourceError("listenbrainz", "unavailable");
    });
    expect((await down.call("POST", "/api/listenbrainz/check"))?.status).toBe(502);
  });

  it("off removes the section and clears the cache; clear-cache clears it", async () => {
    const { call, write, clearCache } = setup({ token: TOKEN }, async () => ({}));
    expect((await call("POST", "/api/listenbrainz/off"))?.body).toEqual({ on: false });
    expect(write).toHaveBeenCalledWith(undefined);
    expect(clearCache).toHaveBeenCalledWith("listenbrainz");
    clearCache.mockClear();
    expect((await call("POST", "/api/listenbrainz/clear-cache"))?.status).toBe(200);
    expect(clearCache).toHaveBeenCalledWith("listenbrainz");
  });

  it("no response ever contains the token", async () => {
    const { call, bodies } = setup({ token: TOKEN, user: "rj" }, async () => ({ user: "rj" }));
    await call("GET", "/api/listenbrainz");
    await call("PUT", "/api/listenbrainz", { token: TOKEN });
    await call("PUT", "/api/listenbrainz", { token: "bad" });
    await call("POST", "/api/listenbrainz/check");
    await call("POST", "/api/listenbrainz/clear-cache");
    await call("POST", "/api/listenbrainz/off");
    await call("GET", "/api/listenbrainz/nowhere");
    expect(bodies.length).toBe(7);
    expect(JSON.stringify(bodies)).not.toContain(TOKEN);
  });
});
