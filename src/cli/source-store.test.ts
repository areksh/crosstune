import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { LimiterClock } from "../sources/limiter.js";
import { cacheFolderSize, fileCacheFiles, fileLastfm, fileListenbrainz, fileMusicbrainz, folderCacheFiles, pruneCacheFolder, sourceRegistry } from "./source-store.js";
import { fileSettings } from "./settings-store.js";

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "source-store-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const KEY = "0123456789abcdef0123456789abcdef";

describe("fileLastfm", () => {
  it("writes, reads and removes the section, leaving other settings alone", () => {
    const dir = temp();
    fileSettings(dir).update((s) => ({ ...s, offerNeverAfterRemove: false }));
    const store = fileLastfm(dir);
    expect(store.read()).toBeUndefined();
    store.write({ username: "rj", apiKey: KEY });
    expect(store.read()).toEqual({ username: "rj", apiKey: KEY });
    expect(fileSettings(dir).read().settings.offerNeverAfterRemove).toBe(false);
    store.write(undefined);
    expect(store.read()).toBeUndefined();
    expect(readFileSync(join(dir, "settings.json"), "utf8")).not.toContain("lastfm");
  });
});

describe("fileCacheFiles", () => {
  it("writes private shards atomically and removes them all", () => {
    const root = temp();
    const dir = join(root, "lastfm");
    const files = fileCacheFiles("lastfm", root);
    expect(files.read("00")).toBeUndefined();
    files.write("00", "{}");
    expect(files.read("00")).toBe("{}");
    expect(statSync(join(dir, "00.json")).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    files.removeAll();
    expect(readdirSync(dir)).toEqual([]);
  });
  it("stamps a shard so that any write, by this process or another, changes it", () => {
    const root = temp();
    const dir = join(root, "lastfm");
    const files = fileCacheFiles("lastfm", root);
    expect(files.stamp("00")).toBeUndefined();
    files.write("00", "{}");
    const first = files.stamp("00");
    expect(first).toBeDefined();
    expect(files.stamp("00")).toBe(first);
    files.write("00", "{}");
    expect(files.stamp("00")).not.toBe(first);
  });
});

describe("fileListenbrainz and fileMusicbrainz", () => {
  it("write, read and remove their sections", () => {
    const dir = temp();
    const lb = fileListenbrainz(dir);
    const mb = fileMusicbrainz(dir);
    expect(lb.read()).toBeUndefined();
    lb.write({});
    mb.write({});
    expect(lb.read()).toEqual({});
    expect(mb.read()).toEqual({});
    lb.write({ token: "01234567-89ab-cdef-0123-456789abcdef", user: "rj" });
    expect(lb.read()).toEqual({ token: "01234567-89ab-cdef-0123-456789abcdef", user: "rj" });
    lb.write(undefined);
    mb.write(undefined);
    expect(lb.read()).toBeUndefined();
    expect(mb.read()).toBeUndefined();
  });
});

function fakeClock(): LimiterClock & { t: number } {
  const c = {
    t: 1_000_000,
    now: () => c.t,
    sleep: async (ms: number) => {
      c.t += ms;
    },
  };
  return c;
}

describe("sourceRegistry", () => {
  const setup = () => {
    const dir = temp();
    const cacheRoot = temp();
    const clock = fakeClock();
    const calls: Array<{ url: string; at: number }> = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      calls.push({ url: String(input), at: clock.t });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const registry = sourceRegistry({ dir, cacheRoot, fetch: fetchImpl, clock, sleep: async () => {} });
    return { dir, cacheRoot, clock, calls, registry };
  };

  it("hands out nothing, and calls nothing, with no sections", () => {
    const { registry, calls } = setup();
    expect(registry.lastfm()).toBeUndefined();
    expect(registry.listenbrainz()).toBeUndefined();
    expect(registry.musicbrainz()).toBeUndefined();
    expect(registry.similarSongs("lastfm")).toBeUndefined();
    expect(registry.similarArtists("listenbrainz")).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("reuses a client until its config changes", () => {
    const { dir, registry } = setup();
    expect(registry.lastfm()).toBeUndefined();
    fileLastfm(dir).write({ username: "rj", apiKey: KEY });
    const first = registry.lastfm();
    expect(first).toBeDefined();
    expect(registry.lastfm()).toBe(first);
    expect(registry.similarSongs("lastfm")).toBe(first);
    fileLastfm(dir).write({ username: "rj2", apiKey: KEY });
    expect(registry.lastfm()).not.toBe(first);
    fileLastfm(dir).write(undefined);
    expect(registry.lastfm()).toBeUndefined();
  });

  it("lets ListenBrainz alone look names up at MusicBrainz, which stays off", async () => {
    const { dir, registry, calls } = setup();
    fileListenbrainz(dir).write({});
    expect(registry.listenbrainz()).toBeDefined();
    expect(registry.musicbrainz()).toBeUndefined();
    await registry.listenbrainz()!.similarTracks("Artist", "Title", 5);
    expect(calls.some((c) => c.url.startsWith("https://musicbrainz.org/"))).toBe(true);
  });

  it("keeps MusicBrainz to one request a second across both users of it", async () => {
    const { dir, registry, calls, clock } = setup();
    fileListenbrainz(dir).write({});
    fileMusicbrainz(dir).write({});
    await Promise.all([
      registry.listenbrainz()!.similarTracks("A", "One", 5),
      registry.musicbrainz()!.recordingIds({ artist: "B", title: "Two" }),
      registry.listenbrainz()!.similarTracks("C", "Three", 5),
    ]);
    const mb = calls.filter((c) => c.url.startsWith("https://musicbrainz.org/")).map((c) => c.at);
    expect(mb.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < mb.length; i++) expect(mb[i]! - mb[i - 1]!).toBeGreaterThanOrEqual(1000);
    expect(clock.t).toBeGreaterThan(1_000_000);
  });

  it("clears one source's cache and leaves the others", async () => {
    const { dir, cacheRoot, registry } = setup();
    fileListenbrainz(dir).write({});
    await registry.listenbrainz()!.similarTracks("A", "One", 5);
    fileCacheFiles("lastfm", cacheRoot).write("00", "{}");
    expect(readdirSync(join(cacheRoot, "listenbrainz")).length).toBeGreaterThan(0);
    registry.clearCache("listenbrainz");
    expect(readdirSync(join(cacheRoot, "listenbrainz"))).toEqual([]);
    expect(readdirSync(join(cacheRoot, "lastfm"))).toEqual(["00.json"]);
  });
});

describe("folderCacheFiles", () => {
  it("writes a shard holding its lock, and leaves no lock behind", () => {
    const dir = join(temp(), "services", "qobuz", "abc");
    const files = folderCacheFiles(dir);
    let held = false;
    files.lock!("00", () => {
      held = readdirSync(dir).includes("00.json.lock");
      files.write("00", "{}");
    });
    expect(held).toBe(true);
    expect(readdirSync(dir)).toEqual(["00.json"]);
  });
});

describe("the cache folder's size", () => {
  it("counts every file under it, and pruning takes the least recently used first", () => {
    const root = temp();
    const one = folderCacheFiles(join(root, "a"));
    const two = folderCacheFiles(join(root, "b", "c"));
    one.write("00", "x".repeat(100));
    two.write("01", "y".repeat(100));
    utimesSync(join(root, "a", "00.json"), new Date(1_000), new Date(1_000));
    expect(cacheFolderSize(root)).toBe(200);
    pruneCacheFolder(root, 150);
    expect(cacheFolderSize(root)).toBe(100);
    expect(two.read("01")).toBe("y".repeat(100));
    expect(cacheFolderSize(join(root, "missing"))).toBe(0);
  });
});
