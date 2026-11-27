import { describe, expect, it } from "vitest";
import type { HealthReport } from "../features/health.js";
import type { AlbumId, ArtistId, PlaylistId, TrackId } from "../services/ids.js";
import {
  afterFix,
  albumLine,
  canSaveOrphans,
  confirmQuestion,
  createdLine,
  doubleLine,
  fixLabel,
  fixRows,
  followedLine,
  headline,
  moreLine,
  resultLine,
  sectionTitle,
  tickedIds,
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
    followed: none,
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
    expect(sectionTitle("partAlbums", 3)).toBe("Albums with 3 or more favourite songs, not favourited (3)");
    expect(sectionTitle("quietArtists", 2)).toBe("Artists you follow with nothing saved (2)");
    expect(sectionTitle("unfollowedArtists", 4)).toBe("Artists you save a lot but do not follow (4)");
    expect(sectionTitle("doubleAlbums", 1)).toBe("Albums favourited in two editions (1)");
    expect(sectionTitle("emptyPlaylists", 1)).toBe("Empty playlists (1)");
    expect(sectionTitle("twinPlaylists", 2)).toBe("Playlists that are nearly the same (2)");
  });
});

describe("albumLine", () => {
  it("shows the share of an album that is saved", () => {
    expect(albumLine({ artist: "David Bowie", title: "Low", saved: 3, of: 11 })).toBe("David Bowie – Low: 3 of 11 songs");
  });
  it("shows only the count when the length is unknown", () => {
    expect(albumLine({ artist: "Bowie", title: "Low", saved: 7 })).toBe("Bowie – Low: 7 songs");
    expect(albumLine({ artist: "Bowie", title: "Low", saved: 1 })).toBe("Bowie – Low: 1 song");
  });
});

describe("doubleLine", () => {
  it("names each edition by its version and year, with the en dash", () => {
    expect(
      doubleLine({
        artist: "Coltrane",
        title: "Blue Train",
        editions: [
          { albumId: "tidal:1" as AlbumId, releaseDate: "1958-01-01" },
          { albumId: "tidal:2" as AlbumId, version: "Remastered", releaseDate: "2012-01-01" },
          { albumId: "tidal:3" as AlbumId },
        ],
      }),
    ).toBe("Coltrane – Blue Train: 1958 and Remastered, 2012 and standard");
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

describe("followedLine", () => {
  const one = { id: "tidal:5" as PlaylistId, name: "Theirs" };
  it("says the followed playlists were not read", () => {
    expect(followedLine(report())).toBe("");
    expect(followedLine(report({ followed: { total: 1, items: [one] } }))).toBe(
      "1 playlist you follow was not read; songs only in it are listed as in no playlist.",
    );
    expect(followedLine(report({ followed: { total: 3, items: [one, one, one] } }))).toBe(
      "3 playlists you follow were not read; songs only in them are listed as in no playlist.",
    );
  });
  it("does not withhold the orphans playlist", () => {
    expect(canSaveOrphans(report({ followed: { total: 1, items: [one] } }))).toBe(true);
  });
});

describe("fixRows and tickedIds", () => {
  const albums = report({
    partAlbums: {
      total: 3,
      items: [
        { albumId: "tidal:a1" as AlbumId, title: "Low", artist: "David Bowie", saved: 3, of: 11 },
        { albumId: "tidal:a2" as AlbumId, title: "Now 51", artist: "Various Artists", saved: 4, various: true },
        { albumId: "tidal:a3" as AlbumId, title: "Heroes", artist: "David Bowie", saved: 5 },
      ],
      albumIds: ["tidal:a1" as AlbumId, "tidal:a3" as AlbumId],
    },
    unfollowedArtists: {
      total: 2,
      items: [
        { id: "tidal:r1" as ArtistId, name: "Nina Simone", saved: 7 },
        { name: "Nobody Knows", saved: 5 },
      ],
      artistIds: ["tidal:r1" as ArtistId],
    },
  });

  it("ticks every album but the compilations", () => {
    expect(fixRows(albums, "albums")).toEqual([
      { id: "tidal:a1", line: "David Bowie – Low: 3 of 11 songs", ticked: true },
      { id: "tidal:a2", line: "Various Artists – Now 51: 4 songs", ticked: false },
      { id: "tidal:a3", line: "David Bowie – Heroes: 5 songs", ticked: true },
    ]);
  });

  it("ticks every artist with an id, and says the one without cannot be followed", () => {
    expect(fixRows(albums, "artists")).toEqual([
      { id: "tidal:r1", line: "Nina Simone: 7 songs", ticked: true },
      { line: "Nobody Knows: 5 songs (cannot be followed from here)", ticked: false },
    ]);
  });

  it("sends the ticked rows shown, in their order", () => {
    const rows = fixRows(albums, "albums");
    expect(tickedIds(rows, new Set(["tidal:a3", "tidal:a1"]))).toEqual(["tidal:a1", "tidal:a3"]);
    expect(tickedIds(rows, new Set(["tidal:a9"]))).toEqual([]);
    expect(tickedIds(fixRows(albums, "artists"), new Set(["tidal:r1"]))).toEqual(["tidal:r1"]);
  });
});

describe("fixLabel and confirmQuestion", () => {
  it("carry the number of ticked rows", () => {
    expect(fixLabel("albums", 3)).toBe("Add 3 albums to my favourites");
    expect(fixLabel("albums", 1)).toBe("Add 1 album to my favourites");
    expect(fixLabel("artists", 4)).toBe("Follow 4 artists");
    expect(fixLabel("artists", 1)).toBe("Follow 1 artist");
    expect(confirmQuestion("albums", 3)).toBe("Add 3 albums to your favourites?");
    expect(confirmQuestion("artists", 1)).toBe("Follow 1 artist?");
  });
});

describe("resultLine", () => {
  it("says what was added when all of it was", () => {
    expect(resultLine("albums", 3, 3)).toBe("Added 3 albums to your favourites.");
    expect(resultLine("albums", 1, 1)).toBe("Added 1 album to your favourites.");
    expect(resultLine("artists", 4, 4)).toBe("Now following 4 artists.");
    expect(resultLine("artists", 1, 1)).toBe("Now following 1 artist.");
  });
  it("says how many were already there", () => {
    expect(resultLine("albums", 3, 12)).toBe("Added 3 albums to your favourites; 9 were already there.");
    expect(resultLine("albums", 3, 4)).toBe("Added 3 albums to your favourites; 1 was already there.");
    expect(resultLine("artists", 3, 4)).toBe("Now following 3 artists; 1 was already followed.");
    expect(resultLine("artists", 1, 3)).toBe("Now following 1 artist; 2 were already followed.");
  });
  it("says there was nothing to add", () => {
    expect(resultLine("albums", 0, 5)).toBe("Nothing to add: they were already in your favourites.");
    expect(resultLine("artists", 0, 2)).toBe("Nothing to add: you already follow them.");
  });
  it("asks for another check when more remain than are shown", () => {
    expect(resultLine("albums", 3, 3, true)).toBe("Added 3 albums to your favourites. Check again to see the rest.");
  });
});

describe("afterFix", () => {
  const rows = [
    { id: "tidal:1", line: "A", ticked: true },
    { id: "tidal:2", line: "B", ticked: false },
    { line: "C", ticked: false },
  ];
  it("drops the rows sent and lowers the count", () => {
    expect(afterFix({ total: 3, rows }, ["tidal:1"])).toEqual({ total: 2, rows: rows.slice(1), rest: false });
  });
  it("says when more remain than are shown", () => {
    expect(afterFix({ total: 250, rows }, ["tidal:1", "tidal:2"])).toEqual({ total: 248, rows: rows.slice(2), rest: true });
  });
});

describe("createdLine", () => {
  it("names the playlist made and its songs", () => {
    expect(createdLine("Loose", 4)).toBe('Created "Loose" with 4 songs.');
    expect(createdLine("Loose", 1)).toBe('Created "Loose" with 1 song.');
    expect(createdLine("Loose", 1200)).toBe('Created "Loose" with 1,200 songs.');
  });
});

describe("types", () => {
  it("track ids are accepted for orphans", () => {
    expect(report({ orphans: { total: 1, items: [], trackIds: ["tidal:1" as TrackId] } }).orphans.trackIds).toHaveLength(1);
  });
});
