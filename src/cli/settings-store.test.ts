import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { changeSettings, DEFAULT_SETTINGS, SettingsError, SettingsFileError } from "../settings/model.js";
import { fileSettings } from "./settings-store.js";

describe("fileSettings", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "crosstune-settings-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the defaults when there is no file, and writes nothing", () => {
    expect(fileSettings(dir).read()).toEqual({ settings: DEFAULT_SETTINGS, problems: [] });
    expect(existsSync(join(dir, "settings.json"))).toBe(false);
  });
  it("hands out settings a caller may change", () => {
    fileSettings(dir).read().settings.never.artists.push("X");
    expect(fileSettings(dir).read().settings.never.artists).toEqual([]);
  });
  it("writes a private, versioned file", () => {
    fileSettings(dir).update((s) => ({ ...s, offerNeverAfterRemove: false }));
    const path = join(dir, "settings.json");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      version: 1, never: { artists: [], tracks: [], albums: [] }, offerNeverAfterRemove: false, neverInManaged: false,
    });
  });
  it("applies each change to what the file holds then, not to what was read earlier", () => {
    const one = fileSettings(dir);
    const two = fileSettings(dir);
    one.read();
    two.update((s) => ({ ...s, never: { ...s.never, artists: ["A"] } }));
    one.update((s) => ({ ...s, offerNeverAfterRemove: false }));
    expect(fileSettings(dir).read().settings).toEqual({
      never: { artists: ["A"], tracks: [], albums: [] }, offerNeverAfterRemove: false, neverInManaged: false,
    });
  });
  it("keeps top-level keys it does not know", () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1, notify: { channels: [] } }));
    fileSettings(dir).update((s) => ({ ...s, offerNeverAfterRemove: false }));
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).notify).toEqual({ channels: [] });
  });
  it("never overwrites a file it cannot read", () => {
    writeFileSync(join(dir, "settings.json"), "{ not json");
    const store = fileSettings(dir);
    expect(() => store.read()).toThrow(SettingsFileError);
    expect(() => store.read()).toThrow(/settings\.json cannot be read; fix or remove it/);
    expect(() => store.update((s) => s)).toThrow(SettingsFileError);
    expect(readFileSync(join(dir, "settings.json"), "utf8")).toBe("{ not json");
  });
  it("never overwrites a file from a newer version", () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 2 }));
    expect(() => fileSettings(dir).update((s) => s)).toThrow(/newer/);
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toEqual({ version: 2 });
  });
  it("reports a bad value and still writes the rest back", () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1, never: { artists: ["A", "/(/"] } }));
    expect(fileSettings(dir).read().problems).toHaveLength(1);
    fileSettings(dir).update((s) => ({ ...s, neverInManaged: true }));
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).never.artists).toEqual(["A"]);
  });
  it("writes nothing when the change throws", () => {
    const store = fileSettings(dir);
    expect(() => store.update((s) => changeSettings(s, { nope: 1 }))).toThrow(SettingsError);
    expect(existsSync(join(dir, "settings.json"))).toBe(false);
  });
});
