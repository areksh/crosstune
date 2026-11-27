import { describe, expect, it } from "vitest";
import type { HealthReport } from "../features/health.js";
import type { AlbumId, ArtistId, PlaylistId, TrackId } from "../services/ids.js";
import {
  albumLine,
  applyBatch,
  canSaveOrphans,
  followHint,
  headline,
  moreLine,
  sectionTitle,
  twinLine,
  unreadLine,
} from "./health-view.js";

const none = { total: 0, items: [] };

function report(over: Partial<HealthReport> = {}): HealthReport {
  return {
    counts: { favouriteTracks: 0, favouriteAlbums: 0, favouriteArtists: 0, playlists: 0, followed: 0 },
    orphans: { ...none, trackIds: [] },
    partAlbums: { ...none, albumIds: [] },
    quietArtists: none,
    unfollowedArtists: { ...none, artistIds: [] },
    doubleAlbums: none,
    emptyPlaylists: none,
    twinPlaylists: none,
    unread: [],
    ...over,
  };
}

describe("headline", () => {
  it("says nothing to tidy for an empty report", () => {
    expect(headline(report())).toBe("Nothing to tidy.");
  });
  it("counts the findings that are not empty", () => {
    const found = report({
      orphans: { total: 40, items: [], trackIds: [] },
      emptyPlaylists: { total: 1, items: [] },
      quietArtists: { total: 2, items: [] },
    });
    expect(headline(found)).toBe("3 things to look at.");
  });
  it("says one thing in the singular", () => {
    expect(headline(report({ emptyPlaylists: { total: 1, items: [] } }))).toBe("1 thing to look at.");
  });
});

describe("sectionTitle", () => {
  it("names each finding with its total", () => {
    expect(sectionTitle("orphans", 12)).toBe("Favourite songs in no playlist (12)");
    expect(sectionTitle("partAlbums", 3)).toBe("Albums mostly saved but not favourited (3)");
    expect(sectionTitle("quietArtists", 2)).toBe("Favourite artists with nothing saved (2)");
    expect(sectionTitle("unfollowedArtists", 4)).toBe("Artists you save a lot but do not follow (4)");
    expect(sectionTitle("doubleAlbums", 1)).toBe("Albums favourited in two editions (1)");
    expect(sectionTitle("emptyPlaylists", 1)).toBe("Empty playlists (1)");
    expect(sectionTitle("twinPlaylists", 2)).toBe("Playlists that are nearly the same (2)");
  });
});

describe("albumLine", () => {
  it("shows the share of an album that is saved", () => {
    expect(albumLine({ artist: "Bowie", title: "Low", saved: 7, of: 12 })).toBe("Bowie -- Low: 7 of 12 songs");
  });
  it("shows only the count when the length is unknown", () => {
    expect(albumLine({ artist: "Bowie", title: "Low", saved: 7 })).toBe("Bowie -- Low: 7 songs");
    expect(albumLine({ artist: "Bowie", title: "Low", saved: 1 })).toBe("Bowie -- Low: 1 song");
  });
});

describe("twinLine", () => {
  const a = { id: "tidal:1" as PlaylistId, name: "Run", count: 30 };
  it("says identical playlists hold the same songs", () => {
    expect(twinLine({ a, b: { ...a, id: "tidal:2" as PlaylistId, name: "Run copy" }, shared: 30, identical: true })).toBe(
      "Run and Run copy: the same 30 songs",
    );
  });
  it("gives each size and what they share", () => {
    expect(twinLine({ a, b: { id: "tidal:2" as PlaylistId, name: "Jog", count: 32 }, shared: 28, identical: false })).toBe(
      "Run (30) and Jog (32): 28 songs in common",
    );
  });
});

describe("moreLine", () => {
  it("counts what is not shown", () => {
    expect(moreLine(250, 200)).toBe("and 50 more");
    expect(moreLine(200, 200)).toBe("");
    expect(moreLine(3, 3)).toBe("");
  });
});

describe("unreadLine and canSaveOrphans", () => {
  const unread = [{ id: "tidal:9" as PlaylistId, name: "Locked", error: "403" }];
  it("warns about playlists that could not be read", () => {
    expect(unreadLine(unread)).toBe(
      "1 playlist could not be read; songs only in them may be listed as in no playlist.",
    );
    expect(unreadLine([...unread, ...unread])).toBe(
      "2 playlists could not be read; songs only in them may be listed as in no playlist.",
    );
    expect(unreadLine([])).toBe("");
  });
  it("offers the orphans playlist only when every playlist was read", () => {
    expect(canSaveOrphans(report())).toBe(true);
    expect(canSaveOrphans(report({ unread }))).toBe(false);
  });
});

describe("followHint", () => {
  it("says how many listed artists have no id", () => {
    const items = [
      { id: "tidal:1" as ArtistId, name: "A", saved: 5 },
      { name: "B", saved: 6 },
      { name: "C", saved: 7 },
    ];
    expect(followHint(items)).toBe("2 of them cannot be followed from here.");
    expect(followHint(items.slice(0, 1))).toBe("");
  });
});

describe("applyBatch", () => {
  const ids = (n: number): AlbumId[] => Array.from({ length: n }, (_, i) => `tidal:${i}` as AlbumId);
  it("sends everything up to 500", () => {
    const batch = applyBatch(ids(500));
    expect(batch.send).toHaveLength(500);
    expect(batch.rest).toBe(0);
  });
  it("sends the first 500 and says so", () => {
    const batch = applyBatch(ids(620));
    expect(batch.send).toEqual(ids(500));
    expect(batch.rest).toBe(120);
    expect(batch.resultLine(500, "albums")).toBe("Added 500; run the check again for the rest.");
  });
  it("words the result when nothing was left over", () => {
    expect(applyBatch(ids(12)).resultLine(12, "albums")).toBe("Added 12 albums.");
    expect(applyBatch(ids(1)).resultLine(1, "albums")).toBe("Added 1 album.");
  });
});

describe("types", () => {
  it("track ids are accepted for orphans", () => {
    expect(report({ orphans: { total: 1, items: [], trackIds: ["tidal:1" as TrackId] } }).orphans.trackIds).toHaveLength(1);
  });
});
