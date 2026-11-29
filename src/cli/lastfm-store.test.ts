import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { fileCacheFiles, fileLastfm, lastfmClientFrom } from "./lastfm-store.js";
import { fileSettings } from "./settings-store.js";

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "lastfm-store-"));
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
    const dir = join(temp(), "lastfm");
    const files = fileCacheFiles(dir);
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
    const dir = join(temp(), "lastfm");
    const files = fileCacheFiles(dir);
    expect(files.stamp("00")).toBeUndefined();
    files.write("00", "{}");
    const first = files.stamp("00");
    expect(first).toBeDefined();
    expect(files.stamp("00")).toBe(first);
    files.write("00", "{}");
    expect(files.stamp("00")).not.toBe(first);
  });
});

describe("lastfmClientFrom", () => {
  it("is off without a section, and reuses the client until the config changes", () => {
    const dir = temp();
    const store = fileLastfm(dir);
    const get = lastfmClientFrom(store, (async () => new Response("{}")) as typeof fetch);
    expect(get()).toBeUndefined();
    store.write({ username: "rj", apiKey: KEY });
    const first = get();
    expect(first).toBeDefined();
    expect(get()).toBe(first);
    store.write({ username: "rj2", apiKey: KEY });
    expect(get()).not.toBe(first);
  });
});
