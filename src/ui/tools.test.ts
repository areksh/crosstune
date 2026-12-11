import { describe, expect, it } from "vitest";
import type { PlaylistId } from "../services/ids.js";
import { newToolView, sourceToolFill, toolLabel, toolsFor } from "./tools.js";

describe("toolsFor", () => {
  it("offers each source its tools", () => {
    expect(toolsFor("playlist")).toEqual(["repeats", "upgrade", "stats", "export", "similar", "combine", "compare", "split", "suggest-songs"]);
    expect(toolsFor("favourites")).toEqual(["repeats", "upgrade", "stats", "export", "split"]);
    expect(toolsFor("all")).toEqual(["repeats", "upgrade", "stats", "export", "health"]);
  });

  it("offers Library health on All playlists only", () => {
    expect(toolsFor("playlist")).not.toContain("health");
    expect(toolsFor("favourites")).not.toContain("health");
    expect(sourceToolFill("health", { kind: "all" })).toEqual({ view: "health" });
    expect(sourceToolFill("health", { kind: "favourites" })).toBeUndefined();
    expect(sourceToolFill("health", { kind: "playlist", id: "tidal:x" as PlaylistId })).toBeUndefined();
    expect(toolLabel("health")).toBe("Library health");
    expect(toolLabel("health", "all")).toBe("Library health");
  });
});

describe("sourceToolFill", () => {
  it("fills a tool for a playlist", () => {
    expect(sourceToolFill("repeats", { kind: "playlist", id: "tidal:x" as PlaylistId })).toEqual({
      view: "deduplicate",
      radios: { "dedup-source": "playlist" },
      fields: { "dedup-playlist-select": "tidal:x" },
    });
    expect(sourceToolFill("upgrade", { kind: "playlist", id: "qobuz:12" as PlaylistId })).toEqual({
      view: "upgrade",
      fields: { "upgrade-source": "playlist:qobuz:12" },
    });
  });

  it("gives Similar artists a link it can read", () => {
    expect(sourceToolFill("similar", { kind: "playlist", id: "qobuz:12" as PlaylistId })?.fields).toEqual({
      "similar-source-link": "https://play.qobuz.com/playlist/12",
    });
    expect(sourceToolFill("similar", { kind: "playlist", id: "tidal:x" as PlaylistId })?.fields).toEqual({
      "similar-source-link": "tidal:x",
    });
  });

  it("fills Favourites and All playlists", () => {
    expect(sourceToolFill("stats", { kind: "all" })).toEqual({ view: "stats", fields: { "stats-source": "everything" } });
    expect(sourceToolFill("export", { kind: "favourites" })).toEqual({
      view: "import-export",
      radios: { "ie-source": "favourite-tracks" },
    });
    expect(sourceToolFill("repeats", { kind: "all" })).toEqual({
      view: "deduplicate",
      radios: { "dedup-source": "all-playlists" },
    });
  });

  it("fills Split from the route, so it needs no fields", () => {
    expect(sourceToolFill("split", { kind: "playlist", id: "tidal:x" as PlaylistId })).toEqual({ view: "split" });
    expect(sourceToolFill("split", { kind: "favourites" })).toEqual({ view: "split" });
    expect(sourceToolFill("split", { kind: "all" })).toBeUndefined();
    expect(toolLabel("split")).toBe("Split");
    expect(sourceToolFill("suggest-songs", { kind: "playlist", id: "tidal:x" as PlaylistId })).toEqual({ view: "suggest-songs" });
    expect(sourceToolFill("suggest-songs", { kind: "favourites" })).toBeUndefined();
    expect(sourceToolFill("suggest-songs", { kind: "all" })).toBeUndefined();
    expect(toolLabel("suggest-songs")).toBe("Suggest songs");
    expect(toolsFor("favourites")).not.toContain("suggest-songs");
    expect(toolsFor("all")).not.toContain("suggest-songs");
  });

  it("offers nothing a source cannot do", () => {
    expect(sourceToolFill("combine", { kind: "favourites" })).toBeUndefined();
    expect(sourceToolFill("similar", { kind: "all" })).toBeUndefined();
  });
});

describe("toolLabel", () => {
  it("labels tools for their source", () => {
    expect(toolLabel("repeats")).toBe("Find repeats");
    expect(toolLabel("repeats", "all")).toBe("Find repeats across them");
    expect(toolLabel("upgrade", "all")).toBe("Upgrade all");
    // It reads favourites as well as every playlist.
    expect(toolLabel("stats", "all")).toBe("Library stats");
    expect(toolLabel("artists")).toBe("Playlist from artists");
  });
});

describe("newToolView", () => {
  it("names each new-playlist tool's section", () => {
    expect(newToolView("artists")).toBe("playlist");
    expect(newToolView("import")).toBe("import-export");
    expect(newToolView("word-play")).toBe("word-play");
  });
});

describe("compare", () => {
  it("is a playlist's tool and a new tool, never on Favourites or All", () => {
    expect(toolsFor("favourites")).not.toContain("compare");
    expect(toolsFor("all")).not.toContain("compare");
    expect(newToolView("compare")).toBe("compare");
    expect(toolLabel("compare")).toBe("Compare playlists");
    expect(toolLabel("compare", "playlist")).toBe("Compare with…");
  });

  it("puts the playlist in the first side", () => {
    expect(sourceToolFill("compare", { kind: "playlist", id: "tidal:x" as PlaylistId })).toEqual({
      view: "compare",
      fields: { "compare-a": "tidal:x" },
    });
    expect(sourceToolFill("compare", { kind: "favourites" })).toBeUndefined();
  });
});
