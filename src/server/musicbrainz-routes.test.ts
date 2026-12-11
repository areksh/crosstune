import { describe, expect, it, vi } from "vitest";

import type { SectionStore, SourceRegistry } from "../cli/source-store.js";
import type { MusicbrainzClient } from "../musicbrainz/client.js";
import type { MusicbrainzConfig } from "../musicbrainz/settings.js";
import { sourceError } from "../sources/errors.js";
import { musicbrainzRoutes } from "./musicbrainz-routes.js";
import type { ApiRequest } from "./router.js";
import type { SourceDeps } from "./source-routes.js";

function setup(check: () => Promise<void> = async () => undefined) {
  let held: MusicbrainzConfig | undefined;
  const write = vi.fn((config: MusicbrainzConfig | undefined) => {
    held = config;
  });
  const store: SectionStore<MusicbrainzConfig> = { read: () => held, write };
  const client = { check: vi.fn(check) } as unknown as MusicbrainzClient & { check: ReturnType<typeof vi.fn> };
  const clearCache = vi.fn();
  const registry = { musicbrainz: () => (held === undefined ? undefined : client), clearCache } as unknown as SourceRegistry;
  const deps = { registry, stores: { musicbrainz: store } } as unknown as SourceDeps;
  const call = (method: string, path: string, body?: unknown) => musicbrainzRoutes({ method, path, headers: {}, body } as ApiRequest, deps);
  return { call, write, clearCache, client };
}

describe("musicbrainz routes", () => {
  it("PUT turns it on without a request, and GET then says so", async () => {
    const { call, write, client } = setup();
    expect((await call("GET", "/api/musicbrainz"))?.body).toEqual({ on: false });
    expect((await call("PUT", "/api/musicbrainz", {}))?.body).toEqual({ on: true });
    expect(write).toHaveBeenCalledWith({});
    expect(client.check).not.toHaveBeenCalled();
    expect((await call("GET", "/api/musicbrainz"))?.body).toEqual({ on: true });
  });

  it("off clears the cache; clear-cache clears it", async () => {
    const { call, write, clearCache } = setup();
    await call("PUT", "/api/musicbrainz", {});
    expect((await call("POST", "/api/musicbrainz/off"))?.body).toEqual({ on: false });
    expect(write).toHaveBeenLastCalledWith(undefined);
    expect(clearCache).toHaveBeenCalledWith("musicbrainz");
    clearCache.mockClear();
    await call("POST", "/api/musicbrainz/clear-cache");
    expect(clearCache).toHaveBeenCalledWith("musicbrainz");
  });

  it("check: 409 when off, ok when on, mapped error when failing", async () => {
    expect((await setup().call("POST", "/api/musicbrainz/check"))?.body).toEqual({ error: "MusicBrainz is not turned on.", kind: "not-on" });
    const ok = setup();
    await ok.call("PUT", "/api/musicbrainz", {});
    expect((await ok.call("POST", "/api/musicbrainz/check"))?.status).toBe(200);
    const down = setup(async () => {
      throw sourceError("musicbrainz", "unavailable");
    });
    await down.call("PUT", "/api/musicbrainz", {});
    expect((await down.call("POST", "/api/musicbrainz/check"))?.status).toBe(502);
  });
});
