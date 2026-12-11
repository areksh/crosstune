import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { TrackId } from "../services/ids.js";
import { removeServiceCache, serviceCacheStore } from "./service-cache-store.js";

const saved = { version: 1 as const, stamp: "s#1", usedAt: 5, tracks: [{ id: "qobuz:1" as TrackId, title: "T", artist: "A" }] };

describe("serviceCacheStore", () => {
  it("keeps each account's cache apart, and names no account in its paths", () => {
    const root = mkdtempSync(join(tmpdir(), "service-cache-"));
    const one = serviceCacheStore(root, "qobuz", "user-1");
    const two = serviceCacheStore(root, "qobuz", "user-2");
    one.playlists.write("qobuz:9", saved);
    expect(one.playlists.read("qobuz:9")).toEqual(saved);
    expect(two.playlists.read("qobuz:9")).toBeUndefined();
    one.entries(() => 1_000, () => 1).set("k", 1);
    expect(one.entries(() => 1_000, () => 1).get("k")).toEqual({ value: 1 });
    expect(two.entries(() => 1_000, () => 1).get("k")).toBeUndefined();
    two.entries(() => 1_000, () => 1).set("j", 2);
    const folders = readdirSync(join(root, "services", "qobuz"));
    expect(folders).toHaveLength(2);
    expect(folders.join()).not.toContain("user");
    one.playlists.remove("qobuz:9");
    expect(one.playlists.read("qobuz:9")).toBeUndefined();
  });

  it("reads a broken saved playlist as nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "service-cache-"));
    const store = serviceCacheStore(root, "tidal", "u");
    store.playlists.write("tidal:x", saved);
    const [folder] = readdirSync(join(root, "services", "tidal"));
    const [file] = readdirSync(join(root, "services", "tidal", folder!, "playlists"));
    writeFileSync(join(root, "services", "tidal", folder!, "playlists", file!), "{trunc");
    expect(store.playlists.read("tidal:x")).toBeUndefined();
  });

  it("is removed whole for a service", () => {
    const root = mkdtempSync(join(tmpdir(), "service-cache-"));
    serviceCacheStore(root, "qobuz", "u").playlists.write("qobuz:1", saved);
    serviceCacheStore(root, "tidal", "u").playlists.write("tidal:1", saved);
    removeServiceCache(root, "qobuz");
    expect(existsSync(join(root, "services", "qobuz"))).toBe(false);
    expect(existsSync(join(root, "services", "tidal"))).toBe(true);
  });
});
