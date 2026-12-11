import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NO_DEFAULTS } from "../settings/model.js";
import {
  fallbackService,
  discoverySizes,
  fieldValues,
  fitOptions,
  FIT_FIELDS,
  forgetOnDefaultChange,
  KEEP_FIELDS,
  keepToSave,
  mayFill,
  PUBLIC_FIELDS,
  RELEASES_INCLUDE_FIELDS,
  RELEASES_SINCE_FIELD,
  serviceToRemember,
  VALUE_FIELDS,
} from "./defaults.js";

const page = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const none = NO_DEFAULTS;

describe("the fields the defaults fill", () => {
  it("each exists exactly once in the page", () => {
    const ids = [...PUBLIC_FIELDS, ...FIT_FIELDS, KEEP_FIELDS.first, KEEP_FIELDS.then, ...Object.values(VALUE_FIELDS), RELEASES_SINCE_FIELD, ...Object.values(RELEASES_INCLUDE_FIELDS)];
    for (const id of ids) {
      expect(page.split(`id="${id}"`).length - 1, id).toBe(1);
    }
  });

  it("the public ones are tick boxes and the fit ones are selects", () => {
    for (const id of PUBLIC_FIELDS) {
      expect(page, id).toMatch(new RegExp(`<input id="${id}" type="checkbox"`));
    }
    for (const id of [...FIT_FIELDS, KEEP_FIELDS.first, KEEP_FIELDS.then]) {
      expect(page, id).toMatch(new RegExp(`<select id="${id}"`));
    }
  });
});

describe("fieldValues", () => {
  it("with no defaults unticks every public box and sets no select", () => {
    const { checked, values } = fieldValues(none);
    expect(Object.keys(checked).sort()).toEqual([...PUBLIC_FIELDS, "health-orphans-public"].sort());
    expect(Object.values(checked).every((on) => on === false)).toBe(true);
    expect(values).toEqual({});
  });

  it("the public default ticks every public box, including the one made in code", () => {
    const { checked } = fieldValues({ ...none, publicPlaylists: true });
    expect(Object.values(checked).every((on) => on === true)).toBe(true);
    expect(checked["playlist-public"]).toBe(true);
    expect(checked["health-orphans-public"]).toBe(true);
  });

  it("the fit default sets every fit select to the minutes", () => {
    const { values } = fieldValues({ ...none, fitMinutes: 60 });
    expect(values).toEqual({ "playlist-fit": "60", "album-fit": "60", "similar-fit": "60" });
  });

  it("the keep default sets the two selects, the second to none when only one is saved", () => {
    expect(fieldValues({ ...none, keep: ["highest-quality", "oldest"] }).values).toEqual({
      "dedup-keep": "highest-quality",
      "dedup-keep-then": "oldest",
    });
    expect(fieldValues({ ...none, keep: ["last-added"] }).values).toEqual({ "dedup-keep": "last-added", "dedup-keep-then": "" });
  });

  it("a second strategy first-added is the no-tie-break option (the then select has no first-added)", () => {
    expect(fieldValues({ ...none, keep: ["highest-quality", "first-added"] }).values).toEqual({
      "dedup-keep": "highest-quality",
      "dedup-keep-then": "",
    });
  });

  it("the service default fills no field", () => {
    expect(fieldValues({ ...none, service: "tidal" })).toEqual(fieldValues(none));
  });
});

describe("fitOptions", () => {
  const offered = ["", "30", "45", "60", "80", "120"];
  it("offers nothing when the length is offered or none is saved", () => {
    expect(fitOptions(offered, 60)).toBeUndefined();
    expect(fitOptions(offered, null)).toBeUndefined();
  });
  it("adds an option for a saved length the tools do not offer", () => {
    expect(fitOptions(offered, 75)).toEqual({ value: "75", label: "About 75 minutes" });
  });
});

describe("mayFill", () => {
  it("fills a field the person has not touched", () => {
    expect(mayFill("playlist-public", false)).toBe(true);
  });
  it("leaves a touched field alone", () => {
    expect(mayFill("playlist-public", true)).toBe(false);
  });
  it("leaves alone the managed form's tick, which the form sets each time it opens", () => {
    expect(mayFill("managed-public", false)).toBe(false);
  });
});

describe("fallbackService", () => {
  it("is the preferred service when it is connected", () => {
    expect(fallbackService(["qobuz", "tidal"], "tidal")).toBe("tidal");
  });
  it("is the first connected when the preferred one is not", () => {
    expect(fallbackService(["qobuz", "tidal"], "spotify")).toBe("qobuz");
  });
  it("is the first connected when none is preferred", () => {
    expect(fallbackService(["tidal", "qobuz"], null)).toBe("tidal");
  });
  it("is nothing when none is connected", () => {
    expect(fallbackService([], "tidal")).toBeUndefined();
  });
});

describe("serviceToRemember", () => {
  it("stores nothing when nothing is remembered, with or without a preferred service", () => {
    expect(serviceToRemember(undefined, ["qobuz", "tidal"], null)).toBe("keep");
    expect(serviceToRemember(undefined, ["qobuz", "tidal"], "tidal")).toBe("keep");
    expect(serviceToRemember(undefined, [], null)).toBe("keep");
  });
  it("keeps a remembered service that is still connected", () => {
    expect(serviceToRemember("qobuz", ["qobuz", "tidal"], "tidal")).toBe("keep");
  });
  it("stores the fallback for a remembered service that is gone: the preferred one when connected, else the first", () => {
    expect(serviceToRemember("spotify", ["qobuz", "tidal"], "tidal")).toBe("tidal");
    expect(serviceToRemember("spotify", ["qobuz", "tidal"], "spotify")).toBe("qobuz");
    expect(serviceToRemember("spotify", ["qobuz", "tidal"], null)).toBe("qobuz");
  });
  it("forgets a remembered service when none is connected", () => {
    expect(serviceToRemember("qobuz", [], "tidal")).toBeUndefined();
  });
  it("keeps all of them remembered while two or more are connected, and falls back as before with one", () => {
    expect(serviceToRemember("all", ["qobuz", "tidal"], "tidal")).toBe("keep");
    expect(serviceToRemember("all", ["tidal"], null)).toBe("tidal");
  });
});

describe("forgetOnDefaultChange", () => {
  it("forgets a remembered service when the default changes", () => {
    expect(forgetOnDefaultChange("qobuz", "tidal", "qobuz")).toBe(true);
    expect(forgetOnDefaultChange("qobuz", null, "tidal")).toBe(true);
    expect(forgetOnDefaultChange("qobuz", "tidal", null)).toBe(true);
  });
  it("keeps all of them remembered when the default changes", () => {
    expect(forgetOnDefaultChange("all", "tidal", "qobuz")).toBe(false);
  });
  it("keeps the remembered service when the default is saved unchanged", () => {
    expect(forgetOnDefaultChange("qobuz", "tidal", "tidal")).toBe(false);
    expect(forgetOnDefaultChange("qobuz", null, null)).toBe(false);
  });
  it("has nothing to forget when nothing is remembered", () => {
    expect(forgetOnDefaultChange(undefined, "tidal", "qobuz")).toBe(false);
  });
});

describe("keepToSave", () => {
  it("saves nothing when the first is not saved, whatever the hidden then holds", () => {
    expect(keepToSave("", "oldest")).toEqual([]);
    expect(keepToSave("", "")).toEqual([]);
  });
  it("saves the first alone when then is empty or the same", () => {
    expect(keepToSave("highest-quality", "")).toEqual(["highest-quality"]);
    expect(keepToSave("highest-quality", "highest-quality")).toEqual(["highest-quality"]);
  });
  it("saves both when they differ", () => {
    expect(keepToSave("highest-quality", "oldest")).toEqual(["highest-quality", "oldest"]);
  });
});

describe("the tool defaults", () => {
  const today = new Date("2026-12-11T10:00:00Z");
  it("fill nothing when none is saved", () => {
    expect(fieldValues(none, today).values).toEqual({});
    expect(fieldValues(none, today).choices).toEqual({});
  });
  it("fill the matching fields", () => {
    const { values } = fieldValues(
      { ...none, tracksPerArtist: 4, suggestCount: 40, suggestSeeds: "all", discoveryArtists: 20, discoveryTracksPerArtist: 6, newReleasesDays: 14 },
      today,
    );
    expect(values).toEqual({
      "per-artist": "4",
      "suggest-count": "40",
      "suggest-cap": "all",
      "managed-discovery-artists": "20",
      "managed-discovery-tracks": "6",
      "releases-since": "2026-11-27",
    });
  });
  it("tick exactly the saved release kinds", () => {
    expect(fieldValues({ ...none, newReleasesInclude: ["album", "live"] }, today).choices).toEqual({
      "releases-include-album": true,
      "releases-include-ep-single": false,
      "releases-include-live": true,
      "releases-include-compilation": false,
    });
  });
  it("leave a form that sets its own fields to that form", () => {
    expect(mayFill(VALUE_FIELDS.discoveryArtists, false)).toBe(false);
    expect(mayFill(VALUE_FIELDS.tracksPerArtist, false)).toBe(true);
  });
  it("give a new discovery job the saved sizes, else the built-in ones", () => {
    expect(discoverySizes(none)).toEqual({ artists: 10, tracks: 3 });
    expect(discoverySizes({ ...none, discoveryArtists: 20 })).toEqual({ artists: 20, tracks: 3 });
    expect(discoverySizes({ ...none, discoveryTracksPerArtist: 6 })).toEqual({ artists: 10, tracks: 6 });
  });
});
