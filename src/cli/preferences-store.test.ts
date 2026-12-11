import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { filePreferences, preferencesReader } from "./preferences-store.js";

const stored = (dir: string) => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).preferences;

describe("filePreferences", () => {
  it("keeps only differences in settings.json, and reads defaults without a file", () => {
    const dir = mkdtempSync(join(tmpdir(), "prefs-store-"));
    const store = filePreferences(dir);
    expect(store.read().ui.port).toBe(4567);
    expect(store.update({ ui: { port: 5000 } }).ui.port).toBe(5000);
    expect(stored(dir)).toEqual({ ui: { port: 5000 } });
    expect(filePreferences(dir).read().ui.port).toBe(5000);
    store.update({ ui: { port: 4567 } });
    expect(stored(dir)).toBeUndefined();
  });

  it("writes nothing for a refused change", () => {
    const dir = mkdtempSync(join(tmpdir(), "prefs-store-"));
    const store = filePreferences(dir);
    store.update({ ui: { port: 5000 } });
    expect(() => store.update({ ui: { port: 80 } })).toThrow("Port");
    expect(stored(dir)).toEqual({ ui: { port: 5000 } });
  });

  it("resets one group or all", () => {
    const dir = mkdtempSync(join(tmpdir(), "prefs-store-"));
    const store = filePreferences(dir);
    store.update({ ui: { port: 5000 }, kept: { runLogDays: 30 } });
    expect(store.reset("kept").kept.runLogDays).toBe(90);
    expect(stored(dir)).toEqual({ ui: { port: 5000 } });
    store.reset();
    expect(stored(dir)).toBeUndefined();
  });
});

describe("preferencesReader", () => {
  it("reads the file again only after a few seconds, and falls back to the defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), "prefs-store-"));
    let t = 0;
    const read = preferencesReader(dir, () => t);
    expect(read().ui.port).toBe(4567);
    filePreferences(dir).update({ ui: { port: 5000 } });
    expect(read().ui.port).toBe(4567);
    t += 5_001;
    expect(read().ui.port).toBe(5000);
    writeFileSync(join(dir, "settings.json"), "{broken");
    t += 5_001;
    expect(read().ui.port).toBe(4567);
  });

  it("reads the new file at once after invalidate", () => {
    const dir = mkdtempSync(join(tmpdir(), "prefs-store-"));
    const read = preferencesReader(dir, () => 0);
    expect(read().ui.port).toBe(4567);
    filePreferences(dir).update({ ui: { port: 5000 } });
    expect(read().ui.port).toBe(4567);
    read.invalidate();
    expect(read().ui.port).toBe(5000);
  });
});
