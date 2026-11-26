import { describe, expect, it } from "vitest";

import { changeSettings, DEFAULT_SETTINGS, readSettings, SettingsError, SettingsFileError, type Settings } from "./model.js";

describe("readSettings", () => {
  it("gives the defaults for an empty object", () => {
    expect(readSettings({ version: 1 })).toEqual({ settings: DEFAULT_SETTINGS, problems: [] });
  });
  it("reads a file with no version as version 1", () => {
    expect(readSettings({})).toEqual({ settings: DEFAULT_SETTINGS, problems: [] });
  });
  it("hands out fresh lists, never the shared defaults", () => {
    const { settings } = readSettings({});
    settings.never.artists.push("X");
    expect(DEFAULT_SETTINGS.never.artists).toEqual([]);
    expect(readSettings({}).settings.never.artists).toEqual([]);
  });
  it("keeps what is good and reports what is not", () => {
    const { settings, problems } = readSettings({
      version: 1,
      never: { artists: ["Drake", 7, "/(/", " drake "], tracks: ["karaoke"], albums: "no" },
      offerNeverAfterRemove: "yes",
      neverInManaged: 1,
    });
    expect(settings).toEqual({
      never: { artists: ["Drake"], tracks: ["karaoke"], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false,
    });
    expect(problems).toHaveLength(5); // 7, "/(/", albums, offerNeverAfterRemove, neverInManaged
    expect(problems.join("\n")).toMatch(/never\.artists/);
    expect(problems.join("\n")).toMatch(/offerNeverAfterRemove/);
    expect(problems.join("\n")).toMatch(/neverInManaged/);
  });
  it("drops a term longer than the limit, with a problem", () => {
    const { settings, problems } = readSettings({ version: 1, never: { artists: ["x".repeat(201)] } });
    expect(settings.never.artists).toEqual([]);
    expect(problems).toHaveLength(1);
  });
  it("reports a never that is not an object", () => {
    const { settings, problems } = readSettings({ never: [] });
    expect(settings.never).toEqual({ artists: [], tracks: [], albums: [] });
    expect(problems).toHaveLength(1);
  });
  it("keeps the first 2000 terms of a kind and reports the rest", () => {
    const many = Array.from({ length: 2001 }, (_, i) => `artist ${i}`);
    const { settings, problems } = readSettings({ never: { artists: many } });
    expect(settings.never.artists).toHaveLength(2000);
    expect(problems).toHaveLength(1);
  });
  it.each([null, [], "text", 3])("refuses %j as not a settings file", (raw) => {
    expect(() => readSettings(raw)).toThrow(SettingsFileError);
  });
  it("refuses a file from a newer version", () => {
    expect(() => readSettings({ version: 2 })).toThrow(/newer/);
    expect(() => readSettings({ version: 2 })).toThrow(SettingsFileError);
  });
});

describe("changeSettings", () => {
  const current: Settings = {
    never: { artists: ["A"], tracks: ["t"], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false,
  };
  it("changes only the keys given", () => {
    expect(changeSettings(current, { offerNeverAfterRemove: false }))
      .toEqual({ ...current, offerNeverAfterRemove: false });
    expect(changeSettings(current, { neverInManaged: true })).toEqual({ ...current, neverInManaged: true });
    expect(changeSettings(current, { never: { artists: ["B", "b", " "] } }).never)
      .toEqual({ artists: ["B"], tracks: ["t"], albums: [] });
  });
  it("does not change the settings it was given", () => {
    const before = structuredClone(current);
    const next = changeSettings(current, { never: { tracks: ["u"] } });
    expect(current).toEqual(before);
    expect(next.never.artists).not.toBe(current.never.artists);
  });
  it.each([
    [{ nope: 1 }, /unknown setting: nope/],
    [{ never: { artists: "A" } }, /never\.artists must be a list of terms/],
    [{ never: { tracks: ["/(/"] } }, /Invalid exclude pattern/],
    [{ never: { labels: [] } }, /unknown setting: never\.labels/],
    [{ never: "x" }, /never must be an object/],
    [{ offerNeverAfterRemove: "no" }, /offerNeverAfterRemove must be true or false/],
    [{ neverInManaged: "on" }, /neverInManaged must be true or false/],
    [{ never: { artists: ["x".repeat(201)] } }, /at most 200 characters/],
    ["text", /settings must be an object/],
  ])("refuses %j", (change, message) => {
    expect(() => changeSettings(current, change)).toThrow(SettingsError);
    expect(() => changeSettings(current, change)).toThrow(message);
  });
  it("refuses more than 2000 terms of one kind", () => {
    const many = Array.from({ length: 2001 }, (_, i) => `artist ${i}`);
    expect(() => changeSettings(current, { never: { artists: many } })).toThrow(/at most 2000/);
  });
});
