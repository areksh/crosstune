import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { cacheSettingsReader, fileCacheSettings } from "./cache-store.js";

describe("fileCacheSettings", () => {
  it("keeps only changes in settings.json, and reads defaults without a file", () => {
    const dir = mkdtempSync(join(tmpdir(), "cache-store-"));
    const store = fileCacheSettings(dir);
    expect(store.read().days.track).toBe(30);
    expect(store.update({ days: { track: 7 } }).days.track).toBe(7);
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).cache).toEqual({ days: { track: 7 } });
    expect(fileCacheSettings(dir).read().days.track).toBe(7);
    store.update({ days: { track: 30 } });
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).cache).toBeUndefined();
  });
});

describe("cacheSettingsReader", () => {
  it("reads the file again only after a few seconds, and falls back to the defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), "cache-store-"));
    let t = 0;
    const read = cacheSettingsReader(dir, () => t);
    expect(read().days.track).toBe(30);
    fileCacheSettings(dir).update({ days: { track: 7 } });
    expect(read().days.track).toBe(30);
    t += 5_001;
    expect(read().days.track).toBe(7);
    writeFileSync(join(dir, "settings.json"), "{broken");
    t += 5_001;
    expect(read().days.track).toBe(30);
  });
});
