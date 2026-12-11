import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { fileCacheSettings } from "./cache-store.js";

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
