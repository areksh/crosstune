import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { addToNever } from "../features/never-list.js";
import { changeSettings, DEFAULT_SETTINGS, NO_DEFAULTS, SettingsError, SettingsFileError, type Settings } from "../settings/model.js";
import { fileSettings } from "./settings-store.js";

/** The settings with these artist terms added, as `settings never add` does it. */
function addToNeverSettings(settings: Settings, terms: string[]): Settings {
  return { ...settings, never: addToNever(settings.never, "artists", terms).never };
}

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
      never: { artists: ["A"], tracks: [], albums: [] }, offerNeverAfterRemove: false, neverInManaged: false, defaults: NO_DEFAULTS,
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

  it("refuses a write past the limit of 2000 terms, and leaves the file as it was", () => {
    const many = Array.from({ length: 2000 }, (_, i) => `artist ${i}`);
    const path = join(dir, "settings.json");
    writeFileSync(path, JSON.stringify({ version: 1, never: { artists: many } }));
    const before = readFileSync(path, "utf8");
    const store = fileSettings(dir);
    expect(() => store.update((s) => addToNeverSettings(s, ["one more"]))).toThrow(SettingsError);
    expect(() => store.update((s) => addToNeverSettings(s, ["one more"]))).toThrow("never.artists may hold at most 2000 terms");
    expect(readFileSync(path, "utf8")).toBe(before);
  });
  it("refuses a write of a term longer than 200 characters", () => {
    const store = fileSettings(dir);
    expect(() => store.update((s) => addToNeverSettings(s, ["x".repeat(201)]))).toThrow(SettingsError);
    expect(existsSync(join(dir, "settings.json"))).toBe(false);
  });
  it("says what a write dropped, and nothing when the file was clean", () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1, never: { artists: ["A", "/(/"] } }));
    const first = fileSettings(dir).update((s) => ({ ...s, neverInManaged: true }));
    expect(first.settings.never.artists).toEqual(["A"]);
    expect(first.problems).toHaveLength(1);
    expect(first.problems[0]).toMatch(/never\.artists: "\/\(\/"/);
    expect(fileSettings(dir).update((s) => s).problems).toEqual([]);
  });
  describe("sections", () => {
    it("reads and writes one section without touching the rest", () => {
      const store = fileSettings(dir);
      store.update((s) => ({ ...s, offerNeverAfterRemove: false }));
      store.section("notify").update(() => ({ channels: [] }));
      expect(store.section("notify").read()).toEqual({ channels: [] });
      expect(store.read().settings.offerNeverAfterRemove).toBe(false);
      store.update((s) => ({ ...s, neverInManaged: true })); // a settings write keeps the section
      expect(store.section("notify").read()).toEqual({ channels: [] });
      expect(store.read().settings.neverInManaged).toBe(true);
      store.section("notify").update(() => undefined); // and it can be removed
      expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).not.toHaveProperty("notify");
      expect(store.section("notify").read()).toBeUndefined();
    });
    it("reads nothing, and writes nothing, from a directory without a file", () => {
      expect(fileSettings(dir).section("notify").read()).toBeUndefined();
      expect(existsSync(join(dir, "settings.json"))).toBe(false);
    });
    it("passes the section's current value to the change", () => {
      const store = fileSettings(dir);
      store.section("notify").update(() => ({ n: 1 }));
      store.section("notify").update((raw) => ({ n: (raw as { n: number }).n + 1 }));
      expect(store.section("notify").read()).toEqual({ n: 2 });
    });
    it("keeps the private mode of the file", () => {
      fileSettings(dir).section("notify").update(() => ({ channels: [] }));
      expect(statSync(join(dir, "settings.json")).mode & 0o777).toBe(0o600);
    });
    it.each(["never", "neverBase", "version", "offerNeverAfterRemove", "neverInManaged", "defaults"])("refuses a section named %s", (name) => {
      expect(() => fileSettings(dir).section(name)).toThrow(/own settings/);
    });
    it("never overwrites an unreadable file through a section", () => {
      const path = join(dir, "settings.json");
      writeFileSync(path, "{ not json");
      const store = fileSettings(dir);
      expect(() => store.section("notify").read()).toThrow(SettingsFileError);
      expect(() => store.section("notify").update(() => ({ channels: [] }))).toThrow(SettingsFileError);
      expect(readFileSync(path, "utf8")).toBe("{ not json");
    });
    it("does not include a section in what read() answers", () => {
      const store = fileSettings(dir);
      store.section("notify").update(() => ({ channels: [{ id: "00000001", type: "desktop" }] }));
      expect(JSON.stringify(store.read())).not.toContain("channels");
    });
  });

  describe("defaults", () => {
    const setDefaults = (store: ReturnType<typeof fileSettings>) =>
      store.update((s) => changeSettings(s, { defaults: { fitMinutes: 45, keep: ["oldest"] } }));
    const addNever = (store: ReturnType<typeof fileSettings>) =>
      store.update((s) => addToNeverSettings(s, ["Drake"]));
    it.each([["defaults then never", true], ["never then defaults", false]])("two writers, %s: both are in the file", (_name, defaultsFirst) => {
      const a = fileSettings(dir);
      const b = fileSettings(dir);
      if (defaultsFirst) {
        setDefaults(a);
        addNever(b);
      } else {
        addNever(a);
        setDefaults(b);
      }
      const { settings } = fileSettings(dir).read();
      expect(settings.never.artists).toEqual(["Drake"]);
      expect(settings.defaults).toEqual({ keep: ["oldest"], publicPlaylists: false, fitMinutes: 45, service: null, similarFrom: "service", suggestFrom: "lastfm", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null });
      expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).defaults.fitMinutes).toBe(45);
    });
    it("writes no defaults key when none are saved, and removes it when they are cleared", () => {
      const store = fileSettings(dir);
      store.update((s) => ({ ...s, offerNeverAfterRemove: false }));
      expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).not.toHaveProperty("defaults");
      setDefaults(store);
      store.update((s) => changeSettings(s, { defaults: { fitMinutes: null, keep: [] } }));
      expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).not.toHaveProperty("defaults");
    });
  });
});
