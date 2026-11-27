import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ListHistory, ListKey } from "../snapshots/model.js";
import { fileSnapshotStore, snapshotFileName } from "./snapshot-store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "snap-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const key: ListKey = { service: "qobuz", kind: "playlist", id: "qobuz:123" };
const history = (k: ListKey = key): ListHistory => ({
  key: k,
  versions: [
    { at: "2026-11-01T10:00:00.000Z", name: "Mix", ids: ["qobuz:1", "qobuz:2"] },
    { at: "2026-11-02T10:00:00.000Z", name: "Mix", ids: [], deleted: true },
  ],
  songs: { "qobuz:1": { title: "One", artist: "A", isrc: "X1" }, "qobuz:2": {} },
});

describe("snapshot store", () => {
  it("the store round-trips a list, lists its keys, and writes nothing readable by others", () => {
    const store = fileSnapshotStore(dir);
    const fav: ListKey = { service: "spotify", kind: "favourite-tracks", id: "" };
    store.save(history());
    store.save(history(fav));
    expect(store.load(key)).toEqual(history());
    expect(store.load(fav)).toEqual(history(fav));
    expect(store.keys()).toHaveLength(2);
    expect(store.keys("qobuz")).toEqual([key]);

    const folder = join(dir, "snapshots", "qobuz");
    expect(statSync(folder).mode & 0o077).toBe(0);
    expect(statSync(join(dir, "snapshots")).mode & 0o077).toBe(0);
    const files = readdirSync(folder);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^playlist-qobuz_123-[0-9a-f]{8}\.json$/);
    expect(statSync(join(folder, files[0]!)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(folder, files[0]!), "utf8").trim().split("\n")).toHaveLength(1); // compact
    expect(readdirSync(folder).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    store.remove(key);
    expect(store.load(key)).toBeUndefined();
    store.remove(key); // quiet
    store.removeService("spotify");
    store.removeService("spotify"); // quiet
    expect(store.keys()).toEqual([]);
  });

  it("names files so two different ids never share one", () => {
    const name = (id: string) => snapshotFileName({ service: "qobuz", kind: "playlist", id });
    expect(snapshotFileName({ service: "tidal", kind: "favourite-albums", id: "" })).toBe("favourite-albums");
    expect(name("qobuz:123")).not.toBe(name("qobuz_123"));
    expect(name("qobuz:123")).not.toBe(name("qobuz/123"));
    expect(name("a.b-c")).toBe("playlist-a.b-c");
    expect(name("../../etc/passwd")).not.toContain("/");
    expect(name("x".repeat(300)).length).toBeLessThan(130);
    expect(name("x".repeat(300))).not.toBe(name("x".repeat(301)));
  });

  it("the store throws for a file it cannot parse, and never for one that is missing", () => {
    const store = fileSnapshotStore(dir);
    expect(store.load(key)).toBeUndefined();
    expect(store.keys()).toEqual([]);
    store.save(history());
    const file = join(dir, "snapshots", "qobuz", readdirSync(join(dir, "snapshots", "qobuz"))[0]!);
    writeFileSync(file, "{not json");
    expect(() => store.load(key)).toThrow(/^snapshots\/qobuz\/playlist-.*\.json cannot be read \(/);
    expect(store.keys()).toEqual([]); // skipped, never thrown
    writeFileSync(file, JSON.stringify({ key, versions: "no", songs: {} }));
    expect(() => store.load(key)).toThrow(/cannot be read/);
    writeFileSync(file, JSON.stringify({ ...history(), key: { ...key, id: "qobuz:999" } }));
    expect(() => store.load(key)).toThrow(/cannot be read/);
  });

  it("a stored version holds no entry id", () => {
    const store = fileSnapshotStore(dir);
    const bad = history();
    (bad.versions[0] as unknown as Record<string, unknown>)["entryIds"] = ["e1"];
    expect(() => store.save(bad)).toThrow(/entry id is never stored/);
    store.save(history());
    const folder = join(dir, "snapshots", "qobuz");
    const stored = JSON.parse(readFileSync(join(folder, readdirSync(folder)[0]!), "utf8")) as ListHistory;
    for (const version of stored.versions) {
      expect(Object.keys(version).every((k) => ["at", "name", "ids", "deleted"].includes(k))).toBe(true);
    }
    // A hand-made file carrying an entry id is refused on load.
    const file = join(folder, readdirSync(folder)[0]!);
    const tampered = JSON.parse(readFileSync(file, "utf8")) as ListHistory;
    (tampered.versions[0] as unknown as Record<string, unknown>)["entries"] = [{ id: "e" }];
    writeFileSync(file, JSON.stringify(tampered));
    expect(() => store.load(key)).toThrow(/cannot be read/);
  });
});
