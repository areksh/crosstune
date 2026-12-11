import { describe, expect, it } from "vitest";

import type { NeverList } from "../features/never-list.js";
import {
  changeSettings,
  checkSettings,
  DEFAULT_SETTINGS,
  mergeNever,
  NO_DEFAULTS,
  readSettings,
  SettingsError,
  SettingsFileError,
  type Settings,
} from "./model.js";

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
      never: { artists: ["Drake"], tracks: ["karaoke"], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false, defaults: NO_DEFAULTS,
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
    never: { artists: ["A"], tracks: ["t"], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false, defaults: NO_DEFAULTS,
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

describe("reading a long list", () => {
  it("reads 2000 terms of each kind quickly (deduplication is linear)", () => {
    const many = (prefix: string) => Array.from({ length: 2000 }, (_, i) => `${prefix} ${i}`);
    const raw = { never: { artists: many("artist"), tracks: many("track"), albums: many("album") } };
    const started = performance.now();
    const { settings, problems } = readSettings(raw);
    const took = performance.now() - started;
    expect(problems).toEqual([]);
    expect(settings.never.artists).toHaveLength(2000);
    expect(took).toBeLessThan(250);
  });
  it("still drops a repeated term of a long list", () => {
    const { settings } = readSettings({ never: { artists: ["Air", ...Array.from({ length: 500 }, (_, i) => `a${i}`), " air "] } });
    expect(settings.never.artists).toHaveLength(501);
  });
});

describe("checkSettings", () => {
  const ok: Settings = { never: { artists: ["A"], tracks: [], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false, defaults: NO_DEFAULTS };
  it("accepts settings within the limits", () => {
    expect(() => checkSettings(ok)).not.toThrow();
  });
  it("refuses more than 2000 terms of one kind", () => {
    const many = Array.from({ length: 2001 }, (_, i) => `t${i}`);
    expect(() => checkSettings({ ...ok, never: { ...ok.never, tracks: many } })).toThrow(SettingsError);
    expect(() => checkSettings({ ...ok, never: { ...ok.never, tracks: many } })).toThrow("never.tracks may hold at most 2000 terms");
  });
  it("refuses a term longer than 200 characters", () => {
    expect(() => checkSettings({ ...ok, never: { ...ok.never, albums: ["x".repeat(201)] } }))
      .toThrow("a term in never.albums may be at most 200 characters");
  });
  it("refuses an invalid pattern", () => {
    expect(() => checkSettings({ ...ok, never: { ...ok.never, artists: ["/(/"] } })).toThrow(SettingsError);
  });
});

describe("mergeNever", () => {
  const list = (artists: string[], tracks: string[] = [], albums: string[] = []): NeverList => ({ artists, tracks, albums });
  it("keeps what was added elsewhere since the page loaded", () => {
    expect(mergeNever(list(["A", "B"]), list(["A"]), list(["A", "C"]))).toEqual(list(["A", "C", "B"]));
  });
  it("is content with a term removed both in the page and elsewhere", () => {
    expect(mergeNever(list(["B"]), list(["A", "B"]), list(["B"]))).toEqual(list(["B"]));
  });
  it("leaves a term removed elsewhere removed though the page still has it", () => {
    expect(mergeNever(list(["B"]), list(["A", "B"]), list(["A", "B", "C"]))).toEqual(list(["B", "C"]));
  });
  it("takes an edit of a term (the old one out, the new one in)", () => {
    expect(mergeNever(list(["Drake", "X"]), list(["Drake"]), list(["Drak"]))).toEqual(list(["Drak", "X"]));
    expect(mergeNever(list(["drake"]), list(["drake"]), list(["Drake"]))).toEqual(list(["Drake"]));
  });
  it("gives exactly the edited lists when nothing changed elsewhere", () => {
    const current = list(["A", "B", "/^the /"], ["live"], ["greatest hits"]);
    const edited = list(["/^the /", "C", "A"], [], ["greatest hits", "karaoke"]);
    expect(mergeNever(current, current, edited)).toEqual(edited);
  });
  it("merges each kind on its own", () => {
    expect(mergeNever(list(["A"], ["t", "u"]), list(["A"], ["t"]), list([], ["t", "v"]))).toEqual(list([], ["t", "v", "u"]));
  });
});

describe("changeSettings with neverBase", () => {
  const current: Settings = {
    never: { artists: ["A", "B"], tracks: ["t"], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false, defaults: NO_DEFAULTS,
  };
  it("merges a kind given in both never and neverBase", () => {
    expect(changeSettings(current, { never: { artists: ["A", "C"] }, neverBase: { artists: ["A"] } }).never)
      .toEqual({ artists: ["A", "C", "B"], tracks: ["t"], albums: [] });
  });
  it("replaces a kind given in never alone, as before", () => {
    expect(changeSettings(current, { never: { artists: ["A", "C"], tracks: ["u"] }, neverBase: { artists: ["A"] } }).never)
      .toEqual({ artists: ["A", "C", "B"], tracks: ["u"], albums: [] });
  });
  it.each([
    [{ neverBase: { artists: [] } }, /neverBase needs never/],
    [{ never: {}, neverBase: "x" }, /neverBase must be an object/],
    [{ never: {}, neverBase: { labels: [] } }, /unknown setting: neverBase\.labels/],
    [{ never: {}, neverBase: { artists: [1] } }, /neverBase\.artists must be a list of terms/],
    [{ never: {}, neverBase: { artists: ["x".repeat(201)] } }, /at most 200 characters/],
  ])("refuses %j", (change, message) => {
    expect(() => changeSettings(current, change)).toThrow(SettingsError);
    expect(() => changeSettings(current, change)).toThrow(message);
  });
});

describe("defaults", () => {
  it("an old file reads as NO_DEFAULTS with no problem", () => {
    expect(readSettings({ version: 1, never: {}, offerNeverAfterRemove: true }).settings.defaults).toEqual(NO_DEFAULTS);
    expect(readSettings({ version: 1 }).problems).toEqual([]);
    expect(NO_DEFAULTS).toEqual({ keep: [], publicPlaylists: false, fitMinutes: null, service: null, similarFrom: "service", suggestFrom: "lastfm", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null });
  });
  it("reads good stored defaults", () => {
    const stored = { keep: ["first-added", "highest-quality"], publicPlaylists: true, fitMinutes: 60, service: "tidal", similarFrom: "lastfm", suggestFrom: "listenbrainz", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null };
    expect(readSettings({ defaults: stored })).toEqual({ settings: { ...DEFAULT_SETTINGS, defaults: stored }, problems: [] });
  });
  it("drops each invalid value with a problem and keeps the others", () => {
    const { settings, problems } = readSettings({
      defaults: { keep: ["best"], publicPlaylists: "yes", fitMinutes: 0, service: "napster" },
    });
    expect(settings.defaults).toEqual(NO_DEFAULTS);
    expect(problems).toHaveLength(4);
    expect(problems[0]).toMatch(/^defaults\.keep: /);
    const mixed = readSettings({ defaults: { keep: ["newest"], publicPlaylists: true, fitMinutes: 1.5, service: "spotify" } });
    expect(mixed.settings.defaults).toEqual({ keep: ["newest"], publicPlaylists: true, fitMinutes: null, service: "spotify", similarFrom: "service", suggestFrom: "lastfm", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null });
    expect(mixed.problems).toHaveLength(1);
  });
  it("drops a keep of three or a repeat, and a defaults that is not an object", () => {
    expect(readSettings({ defaults: { keep: ["oldest", "newest", "last-added"] } }).problems).toHaveLength(1);
    expect(readSettings({ defaults: { keep: ["oldest", "oldest"] } }).settings.defaults.keep).toEqual([]);
    expect(readSettings({ defaults: [] })).toMatchObject({ problems: ["defaults must be an object"] });
  });
  it("never hands out defaults that alias NO_DEFAULTS or the stored ones", () => {
    const { settings } = readSettings({});
    settings.defaults.keep.push("oldest");
    expect(NO_DEFAULTS.keep).toEqual([]);
    expect(DEFAULT_SETTINGS.defaults.keep).toEqual([]);
    expect(readSettings({}).settings.defaults.keep).toEqual([]);
    const current = readSettings({ defaults: { keep: ["newest"] } }).settings;
    const next = changeSettings(current, { offerNeverAfterRemove: false });
    next.defaults.keep.push("oldest");
    expect(current.defaults.keep).toEqual(["newest"]);
    const changed = changeSettings(current, { defaults: { fitMinutes: 30 } });
    changed.defaults.keep.push("oldest");
    expect(current.defaults.keep).toEqual(["newest"]);
  });

  const current: Settings = {
    ...DEFAULT_SETTINGS,
    never: { artists: ["A"], tracks: [], albums: [] },
    defaults: { keep: ["newest"], publicPlaylists: true, fitMinutes: 60, service: "qobuz", similarFrom: "service", suggestFrom: "lastfm", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null },
  };
  it("merges only the keys given, leaving the never-list and the other defaults", () => {
    const next = changeSettings(current, { defaults: { fitMinutes: 90 } });
    expect(next.defaults).toEqual({ keep: ["newest"], publicPlaylists: true, fitMinutes: 90, service: "qobuz", similarFrom: "service", suggestFrom: "lastfm", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null });
    expect(next.never).toEqual(current.never);
    expect(changeSettings(current, { defaults: { keep: ["oldest", "last-added"], publicPlaylists: false, service: "spotify" } }).defaults)
      .toEqual({ keep: ["oldest", "last-added"], publicPlaylists: false, fitMinutes: 60, service: "spotify", similarFrom: "service", suggestFrom: "lastfm", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null });
  });
  it("clears keep with [] and fit and service with null", () => {
    expect(changeSettings(current, { defaults: { keep: [], fitMinutes: null, service: null } }).defaults)
      .toEqual({ keep: [], publicPlaylists: true, fitMinutes: null, service: null, similarFrom: "service", suggestFrom: "lastfm", tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null });
  });
  it("reads a missing similarFrom as service", () => expect(readSettings({}).settings.defaults.similarFrom).toBe("service"));
  it("reports a bad similarFrom", () => {
    const r = readSettings({ defaults: { similarFrom: "deezer" } });
    expect(r.settings.defaults.similarFrom).toBe("service");
    expect(r.problems.join()).toMatch(/similarFrom/);
  });
  it("changes similarFrom", () => expect(changeSettings(current, { defaults: { similarFrom: "lastfm" } }).defaults.similarFrom).toBe("lastfm"));
  it("refuses an unknown source", () => {
    expect(() => changeSettings(current, { defaults: { similarFrom: "x" } })).toThrow(SettingsError);
    expect(() => changeSettings(current, { defaults: { similarFrom: "x" } })).toThrow("defaults.similarFrom must be one of: service, qobuz, tidal, lastfm, listenbrainz");
  });
  it("reads a missing suggestFrom as lastfm", () => expect(readSettings({}).settings.defaults.suggestFrom).toBe("lastfm"));
  it("drops a bad suggestFrom with a problem", () => {
    const r = readSettings({ defaults: { suggestFrom: "x" } });
    expect(r.settings.defaults.suggestFrom).toBe("lastfm");
    expect(r.problems).toContain('defaults.suggestFrom: "x" is not one of: lastfm, listenbrainz');
  });
  it("changes suggestFrom, strictly", () => {
    expect(changeSettings(current, { defaults: { suggestFrom: "listenbrainz" } }).defaults.suggestFrom).toBe("listenbrainz");
    expect(() => changeSettings(current, { defaults: { suggestFrom: "nope" } })).toThrow("defaults.suggestFrom must be one of: lastfm, listenbrainz");
  });
  it("round-trips similarFrom listenbrainz", () => {
    expect(changeSettings(current, { defaults: { similarFrom: "listenbrainz" } }).defaults.similarFrom).toBe("listenbrainz");
    expect(readSettings({ defaults: { similarFrom: "listenbrainz" } }).settings.defaults.similarFrom).toBe("listenbrainz");
  });
  it.each([
    [{ defaults: "x" }, /defaults must be an object/],
    [{ defaults: { fitMinutes: 0 } }, /defaults\.fitMinutes must be a whole number from 1 to 1440, or null/],
    [{ defaults: { fitMinutes: 1441 } }, /from 1 to 1440/],
    [{ defaults: { fitMinutes: 2.5 } }, /whole number/],
    [{ defaults: { fitMinutes: "60" } }, /whole number/],
    [{ defaults: { keep: ["best"] } }, /defaults\.keep must be one or two of: first-added, last-added, highest-quality, oldest, newest/],
    [{ defaults: { keep: ["oldest", "newest", "last-added"] } }, /one or two of/],
    [{ defaults: { keep: ["oldest", "oldest"] } }, /one or two of/],
    [{ defaults: { keep: "oldest" } }, /one or two of/],
    [{ defaults: { service: "napster" } }, /defaults\.service must be one of: qobuz, tidal, spotify, or null/],
    [{ defaults: { publicPlaylists: "yes" } }, /defaults\.publicPlaylists must be true or false/],
    [{ defaults: { colour: "blue" } }, /unknown default: colour/],
  ])("refuses %j", (change, message) => {
    expect(() => changeSettings(current, change)).toThrow(SettingsError);
    expect(() => changeSettings(current, change)).toThrow(message);
  });
  it("applies defaults and never-list keys of one change together", () => {
    const next = changeSettings(current, { never: { artists: ["A", "B"] }, defaults: { fitMinutes: null } });
    expect(next.never.artists).toEqual(["A", "B"]);
    expect(next.defaults.fitMinutes).toBeNull();
  });
});

describe("tool defaults", () => {
  const good = {
    tracksPerArtist: 5,
    suggestCount: 40,
    suggestSeeds: "all",
    newReleasesDays: 14,
    newReleasesInclude: ["album", "live"],
    discoveryArtists: 20,
    discoveryTracksPerArtist: 4,
  };
  it("are null (the built-in value) by default and in an old file", () => {
    expect(NO_DEFAULTS).toMatchObject({ tracksPerArtist: null, suggestCount: null, suggestSeeds: null, newReleasesDays: null, newReleasesInclude: null, discoveryArtists: null, discoveryTracksPerArtist: null });
    expect(readSettings({ defaults: { fitMinutes: 30 } }).settings.defaults.suggestSeeds).toBeNull();
  });
  it("are read when good, without a problem", () => {
    const read = readSettings({ defaults: good });
    expect(read.settings.defaults).toMatchObject(good);
    expect(read.problems).toEqual([]);
  });
  it.each([
    ["tracksPerArtist", 0], ["tracksPerArtist", 101], ["tracksPerArtist", 2.5],
    ["suggestCount", 0], ["suggestCount", 101],
    ["suggestSeeds", 75], ["suggestSeeds", "100"],
    ["newReleasesDays", 0], ["newReleasesDays", 366],
    ["newReleasesInclude", []], ["newReleasesInclude", ["albums"]], ["newReleasesInclude", ["album", "album"]], ["newReleasesInclude", "album"],
    ["discoveryArtists", 51], ["discoveryArtists", 0],
    ["discoveryTracksPerArtist", 11], ["discoveryTracksPerArtist", "3"],
  ])("a stored %s of %j is dropped with a problem, and a change refuses it", (key, value) => {
    const read = readSettings({ defaults: { [key]: value } });
    expect(read.settings.defaults[key as keyof typeof good]).toBeNull();
    expect(read.problems).toHaveLength(1);
    expect(read.problems[0]).toMatch(new RegExp(`^defaults\\.${key}: `));
    expect(() => changeSettings(DEFAULT_SETTINGS, { defaults: { [key]: value } })).toThrow(new RegExp(`^defaults\\.${key} must be `));
  });
  it("take the edges of their ranges", () => {
    const edges = { tracksPerArtist: 100, suggestCount: 1, newReleasesDays: 365, discoveryArtists: 50, discoveryTracksPerArtist: 10 };
    expect(changeSettings(DEFAULT_SETTINGS, { defaults: edges }).defaults).toMatchObject(edges);
    expect(changeSettings(DEFAULT_SETTINGS, { defaults: { tracksPerArtist: 1, discoveryArtists: 1 } }).defaults).toMatchObject({ tracksPerArtist: 1, discoveryArtists: 1 });
  });
  it("change one at a time and clear with null", () => {
    const set = changeSettings(DEFAULT_SETTINGS, { defaults: good });
    expect(set.defaults).toMatchObject(good);
    const cleared = changeSettings(set, { defaults: { suggestSeeds: null, newReleasesInclude: null, newReleasesDays: null } });
    expect(cleared.defaults).toMatchObject({ ...good, suggestSeeds: null, newReleasesInclude: null, newReleasesDays: null });
  });
  it("never alias the include list of another copy", () => {
    const set = changeSettings(DEFAULT_SETTINGS, { defaults: { newReleasesInclude: ["album"] } });
    const next = changeSettings(set, { offerNeverAfterRemove: false });
    next.defaults.newReleasesInclude!.push("live");
    expect(set.defaults.newReleasesInclude).toEqual(["album"]);
  });
});
