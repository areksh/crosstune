import { describe, expect, it } from "vitest";

import { qid } from "../services/ids.test-support.js";
import {
  parseBackupArgs,
  parseSnapshotsArgs,
  parseSplitArgs,
  parseSuggestSongsArgs,
  parseJobsArgs,
  parseNotifyArgs,
  parseLoginArgs,
  parseDoctorArgs,
  parseCopyArgs,
  parseRunDueArgs,
  parseScheduleArgs,
  parseServeArgs,
  parseWindow,
  extractLogLevel,
  parseAlbumArgs,
  parseCombineArgs,
  parseCompareArgs,
  parseDedupeArgs,
  parseExportArgs,
  parseHealthArgs,
  parseHistoryArgs,
  parseImportArgs,
  importFormatUnknown,
  parseNewReleasesArgs,
  parsePlaylistArgs,
  parseSettingsArgs,
  parseSimilarArgs,
  parseStatsArgs,
  parseUndoArgs,
  parseRemoveArtistsArgs,
  parseUpgradeArgs,
  parseWordPlayArgs,
} from "./args.js";
import { NO_DEFAULTS } from "../settings/model.js";

describe("extractLogLevel", () => {
  it("defaults to info and leaves the arguments untouched", () => {
    expect(extractLogLevel(["deduplicate", "--favourites"])).toEqual({
      level: "info",
      rest: ["deduplicate", "--favourites"],
    });
  });

  it("extracts --loglevel and strips it from the rest", () => {
    expect(
      extractLogLevel(["--loglevel", "debug", "check"]),
    ).toEqual({ level: "debug", rest: ["check"] });
  });

  it("accepts the --loglevel=<level> form anywhere in the arguments", () => {
    expect(
      extractLogLevel(["deduplicate", "--loglevel=warn", "--favourites"]),
    ).toEqual({ level: "warn", rest: ["deduplicate", "--favourites"] });
  });

  it("throws on an invalid level", () => {
    expect(() => extractLogLevel(["--loglevel", "verbose"])).toThrow(
      /loglevel/i,
    );
  });

  it("throws when --loglevel has no value", () => {
    expect(() => extractLogLevel(["check", "--loglevel"])).toThrow(/loglevel/i);
  });
});

describe("parsePlaylistArgs", () => {
  it("parses the name, artists, track count and public flag", () => {
    const parsed = parsePlaylistArgs([
      "--name",
      "Trip Hop",
      "--tracks",
      "5",
      "--public",
      "Portishead",
      "Massive Attack",
    ]);
    expect(parsed).toEqual({
      ignoreNever: false,
      playlistName: "Trip Hop",
      tracksPerArtist: 5,
      isPublic: true,
      artists: ["Portishead", "Massive Attack"],
    });
  });

  it("defaults isPublic to false and leaves tracksPerArtist unset", () => {
    const parsed = parsePlaylistArgs(["--name", "Mix", "Wire"]);
    expect(parsed.isPublic).toBe(false);
    expect(parsed.tracksPerArtist).toBeUndefined();
    expect(parsed.artists).toEqual(["Wire"]);
  });

  it("throws when --name is missing", () => {
    expect(() => parsePlaylistArgs(["Artist"])).toThrow(/name/i);
  });

  it("throws when --tracks is not a positive integer", () => {
    expect(() =>
      parsePlaylistArgs(["--name", "x", "--tracks", "abc", "A"]),
    ).toThrow(/tracks/i);
    expect(() =>
      parsePlaylistArgs(["--name", "x", "--tracks", "0", "A"]),
    ).toThrow(/tracks/i);
  });

  it("collects repeated --exclude-track and --exclude-album terms", () => {
    const parsed = parsePlaylistArgs([
      "--name",
      "x",
      "--exclude-track",
      "live",
      "--exclude-album",
      "greatest hits",
      "--exclude-track",
      "/remix|edit/",
      "A",
    ]);
    expect(parsed.filter).toEqual({
      excludeTracks: ["live", "/remix|edit/"],
      excludeAlbums: ["greatest hits"],
      excludeArtists: [],
    });
    expect(parsed.artists).toEqual(["A"]);
  });

  it("collects repeated --exclude-artist names", () => {
    const parsed = parsePlaylistArgs([
      "--name",
      "x",
      "--exclude-artist",
      "Drake",
      "--exclude-artist",
      "/^the /",
      "A",
    ]);
    expect(parsed.filter).toEqual({
      excludeTracks: [],
      excludeAlbums: [],
      excludeArtists: ["Drake", "/^the /"],
    });
    expect(parsed.artists).toEqual(["A"]);
  });

  it("rejects an --exclude-artist with no value or an invalid regex", () => {
    expect(() => parsePlaylistArgs(["--name", "x", "--exclude-artist"])).toThrow(
      /--exclude-artist/,
    );
    expect(() =>
      parsePlaylistArgs(["--name", "x", "--exclude-artist", "/[/", "A"]),
    ).toThrow(/\/\[\//);
  });

  it("omits the filter when no exclude flag is given", () => {
    expect(parsePlaylistArgs(["--name", "x", "A"]).filter).toBeUndefined();
  });

  it("rejects an exclude flag with no value or an invalid regex", () => {
    expect(() => parsePlaylistArgs(["--name", "x", "--exclude-track"])).toThrow(
      /--exclude-track/,
    );
    expect(() =>
      parsePlaylistArgs(["--name", "x", "--exclude-album", "/(oops/", "A"]),
    ).toThrow(/\/\(oops\//);
  });
});

describe("parseAlbumArgs", () => {
  it("parses the name, album lines, preference and public flag", () => {
    const parsed = parseAlbumArgs([
      "--name",
      "Classics",
      "--prefer",
      "oldest",
      "--public",
      "Radiohead - OK Computer",
      "Daft Punk - Discovery",
    ]);
    expect(parsed).toEqual({
      ignoreNever: false,
      playlistName: "Classics",
      preference: "oldest",
      isPublic: true,
      entries: ["Radiohead - OK Computer", "Daft Punk - Discovery"],
    });
  });

  it("defaults preference to highest-quality and isPublic to false", () => {
    const parsed = parseAlbumArgs(["--name", "Mix", "Wire - Pink Flag"]);
    expect(parsed.preference).toBe("highest-quality");
    expect(parsed.isPublic).toBe(false);
    expect(parsed.entries).toEqual(["Wire - Pink Flag"]);
  });

  it("throws when --name is missing", () => {
    expect(() => parseAlbumArgs(["Radiohead - OK Computer"])).toThrow(/name/i);
  });

  it("throws on an unsupported --prefer value", () => {
    expect(() =>
      parseAlbumArgs(["--name", "x", "--prefer", "cheapest", "A - B"]),
    ).toThrow(/prefer/i);
  });

  it("parses exclude terms and a --discs list into a filter", () => {
    const parsed = parseAlbumArgs([
      "--name",
      "x",
      "--discs",
      "1,3-4",
      "--exclude-track",
      "demo",
      "--exclude-album",
      "live",
      "--exclude-artist",
      "Various Artists",
      "A - B",
    ]);
    expect(parsed.filter).toEqual({
      excludeTracks: ["demo"],
      excludeAlbums: ["live"],
      excludeArtists: ["Various Artists"],
      discs: [1, 3, 4],
    });
    expect(parsed.entries).toEqual(["A - B"]);
  });

  it("rejects a malformed or missing --discs list", () => {
    expect(() => parseAlbumArgs(["--name", "x", "--discs", "two", "A - B"])).toThrow(
      /disc/i,
    );
    expect(() => parseAlbumArgs(["--name", "x", "--discs"])).toThrow(/--discs/);
  });

  it("parses a discography with its defaults (studio albums, one version each)", () => {
    const parsed = parseAlbumArgs(["--name", "All", "--discography", "Portishead"]);
    expect(parsed).toEqual({
      ignoreNever: false,
      playlistName: "All",
      preference: "highest-quality",
      isPublic: false,
      entries: [],
      discography: { artist: "Portishead", include: ["album"], allVersions: false },
    });
  });

  it("parses --include and --all-versions with a discography", () => {
    const parsed = parseAlbumArgs([
      "--name",
      "All",
      "--discography",
      "Portishead",
      "--include",
      "albums,eps,live,compilations",
      "--all-versions",
      "--prefer",
      "oldest",
    ]);
    expect(parsed.discography).toEqual({
      artist: "Portishead",
      include: ["album", "ep-single", "live", "compilation"],
      allVersions: true,
    });
    expect(parsed.preference).toBe("oldest");
  });

  it("rejects an invalid discography", () => {
    expect(() => parseAlbumArgs(["--name", "x", "--discography"])).toThrow(/artist/);
    expect(() =>
      parseAlbumArgs(["--name", "x", "--discography", "A", "--include", "bootlegs"]),
    ).toThrow(/bootlegs/);
    expect(() => parseAlbumArgs(["--name", "x", "--discography", "A", "B - C"])).toThrow(
      /not both/,
    );
    expect(() => parseAlbumArgs(["--name", "x", "--include", "live", "B - C"])).toThrow(
      /--discography/,
    );
    expect(() => parseAlbumArgs(["--name", "x", "--all-versions", "B - C"])).toThrow(
      /--discography/,
    );
  });
});

describe("parseDedupeArgs", () => {
  it("parses a playlist source with defaults (first-added, report-only)", () => {
    expect(parseDedupeArgs(["--playlist", "555"])).toEqual({
      source: { type: "playlist", playlistId: qid(555) },
      keep: ["first-added"],
      apply: false,
      includeVersions: false,
    });
    expect(parseDedupeArgs(["--favourites", "--include-versions"]).includeVersions).toBe(true);
  });

  it("parses a favourites source (both spellings)", () => {
    expect(parseDedupeArgs(["--favourites"]).source).toEqual({
      type: "favourites",
    });
    expect(parseDedupeArgs(["--favorites"]).source).toEqual({
      type: "favourites",
    });
  });

  it("parses the supported --keep strategies", () => {
    for (const keep of [
      "first-added",
      "last-added",
      "highest-quality",
      "oldest",
      "newest",
    ] as const) {
      expect(parseDedupeArgs(["--favourites", "--keep", keep]).keep).toEqual([keep]);
    }
  });

  it("parses a comma-separated --keep chain", () => {
    expect(
      parseDedupeArgs(["--favourites", "--keep", "highest-quality, oldest"]).keep,
    ).toEqual(["highest-quality", "oldest"]);
  });

  it("throws when any part of a --keep chain is unknown, or it is empty", () => {
    expect(() =>
      parseDedupeArgs(["--favourites", "--keep", "highest-quality,cheapest"]),
    ).toThrow(/keep/i);
    expect(() => parseDedupeArgs(["--favourites", "--keep", "oldest,"])).toThrow(/keep/i);
    expect(() => parseDedupeArgs(["--favourites", "--keep"])).toThrow(/keep/i);
  });

  it("parses the all-playlists source", () => {
    expect(parseDedupeArgs(["--all-playlists"]).source).toEqual({ type: "all-playlists" });
    expect(() => parseDedupeArgs(["--all-playlists", "--favourites"])).toThrow(/only one/i);
  });

  it("parses --apply", () => {
    expect(parseDedupeArgs(["--favourites", "--apply"]).apply).toBe(true);
  });

  it("throws on an unsupported --keep strategy", () => {
    expect(() =>
      parseDedupeArgs(["--favourites", "--keep", "cheapest"]),
    ).toThrow(/keep/i);
  });

  it("throws when no source is given", () => {
    expect(() => parseDedupeArgs([])).toThrow(/source/i);
  });

  it("throws when both sources are given", () => {
    expect(() =>
      parseDedupeArgs(["--playlist", "1", "--favourites"]),
    ).toThrow(/only one/i);
  });

  it("throws on a non-numeric playlist id", () => {
    expect(() => parseDedupeArgs(["--playlist", "abc"])).toThrow(/playlist/i);
  });
});

describe("parseExportArgs", () => {
  it("parses a favourites source with a format", () => {
    expect(parseExportArgs(["--favourites", "--format", "csv"])).toEqual({
      source: { type: "favourite-tracks" },
      format: "csv",
    });
  });

  it("parses a playlist source and an output file", () => {
    expect(parseExportArgs(["--playlist", "42", "--out", "list.m3u"])).toEqual({
      source: { type: "playlist", playlistId: qid(42) },
      out: "list.m3u",
    });
  });

  it("parses an account backup source", () => {
    expect(parseExportArgs(["--account"])).toEqual({ source: { type: "account" } });
  });

  it("requires a source", () => {
    expect(() => parseExportArgs(["--format", "csv"])).toThrow(/source is required/);
  });

  it("rejects more than one source", () => {
    expect(() => parseExportArgs(["--favourites", "--account"])).toThrow(/only one/);
  });

  it("rejects an invalid format and a non-numeric playlist id", () => {
    expect(() => parseExportArgs(["--favourites", "--format", "xml"])).toThrow(/--format/);
    expect(() => parseExportArgs(["--playlist", "x"])).toThrow(/numeric id/);
  });

  it("parses every playlist into an output directory", () => {
    expect(
      parseExportArgs(["--all-playlists", "--out-dir", "lists", "--format", "m3u"]),
    ).toEqual({
      source: { type: "all-playlists" },
      format: "m3u",
      outDir: "lists",
    });
  });

  it("requires --out-dir with --all-playlists, and only there", () => {
    expect(() => parseExportArgs(["--all-playlists"])).toThrow(/--out-dir/);
    expect(() => parseExportArgs(["--all-playlists", "--out-dir", "d", "--out", "f"])).toThrow(
      /--out-dir/,
    );
    expect(() => parseExportArgs(["--favourites", "--out-dir", "d"])).toThrow(/--all-playlists/);
    expect(() => parseExportArgs(["--all-playlists", "--out-dir"])).toThrow(/--out-dir/);
  });

  it("refuses a Spotify format for export (it is import-only)", () => {
    expect(() => parseExportArgs(["--favourites", "--format", "spotify"])).toThrow(/--format/);
  });
});

describe("parseImportArgs", () => {
  it.each(["apple-xml", "apple-text", "shazam", "tunemymusic", "soundiiz"])(
    "accepts --format %s",
    (name) => {
      expect(parseImportArgs(["--favourites", "--format", name, "f.dat"]).format).toBe(name);
    },
  );

  it("lists every format name when one is unknown", () => {
    expect(() => parseImportArgs(["--favourites", "--format", "nope", "f"])).toThrow(
      /apple-xml, apple-text, shazam, tunemymusic, soundiiz/,
    );
  });

  it("takes --list <name> for a foreign format or no format", () => {
    expect(parseImportArgs(["--favourites", "--format", "tunemymusic", "--list", "Road trip", "f.csv"]).list).toBe(
      "Road trip",
    );
    expect(parseImportArgs(["--favourites", "--list", "A", "f.csv"]).list).toBe("A");
    expect(parseImportArgs(["--favourites", "f.csv"]).list).toBeUndefined();
  });

  it("refuses --list with one of crosstune's own formats, and without a name", () => {
    expect(() => parseImportArgs(["--favourites", "--format", "json", "--list", "A", "f"])).toThrow(
      "--list is for a file that holds several lists (an Apple Music library, a TuneMyMusic file).",
    );
    expect(() => parseImportArgs(["--favourites", "--list"])).toThrow(/--list/);
  });

  it("refuses --list when restoring a backup", () => {
    expect(() => parseImportArgs(["--account", "--list", "A", "backup.json"])).toThrow(
      "--list does not apply to restoring a backup",
    );
  });

  it("names every import format when the format cannot be told", () => {
    expect(importFormatUnknown()).toBe(
      "Could not tell the format from the file's content or name; pass --format " +
        "<json|csv|text|m3u|spotify|apple-xml|apple-text|shazam|tunemymusic|soundiiz>",
    );
  });

  it("parses a favourites target and a file", () => {
    expect(parseImportArgs(["--favourites", "tracks.csv"])).toEqual({
      target: { type: "favourites" },
      file: "tracks.csv",
      isPublic: false,
      apply: false,
      acceptLikely: false,
    });
  });

  it("parses a new-playlist target with public and apply", () => {
    expect(
      parseImportArgs(["--new-playlist", "Mix", "--public", "--apply", "in.txt"]),
    ).toEqual({
      target: { type: "playlist-new", name: "Mix" },
      file: "in.txt",
      isPublic: true,
      apply: true,
      acceptLikely: false,
    });
  });

  it("parses an account restore target", () => {
    expect(parseImportArgs(["--account", "backup.json"])).toEqual({
      target: { type: "account" },
      file: "backup.json",
      isPublic: false,
      apply: false,
      acceptLikely: false,
    });
  });

  it("requires a target and exactly one file", () => {
    expect(() => parseImportArgs(["file.csv"])).toThrow(/target is required/);
    expect(() => parseImportArgs(["--favourites"])).toThrow(/file to import is required/);
    expect(() => parseImportArgs(["--favourites", "a.csv", "b.csv"])).toThrow(/only one file/);
  });

  it("rejects more than one target", () => {
    expect(() => parseImportArgs(["--favourites", "--account", "f.json"])).toThrow(/only one/);
  });

  it("takes the first song for each line to check only with --accept-likely", () => {
    expect(parseImportArgs(["--favourites", "--apply", "--accept-likely", "titles.txt"])).toEqual({
      target: { type: "favourites" },
      file: "titles.txt",
      isPublic: false,
      apply: true,
      acceptLikely: true,
    });
  });

  it("accepts the import-only spotify format", () => {
    expect(parseImportArgs(["--new-playlist", "From Spotify", "--format", "spotify", "x.csv"])).toEqual({
      target: { type: "playlist-new", name: "From Spotify" },
      file: "x.csv",
      format: "spotify",
      isPublic: false,
      apply: false,
      acceptLikely: false,
    });
  });
});

describe("parseSimilarArgs", () => {
  it("takes --similar-from", () => {
    expect(parseSimilarArgs(["--name", "G", "--similar-from", "lastfm", "Nirvana"]).similarFrom).toBe("lastfm");
    expect(parseSimilarArgs(["--playlist", "42", "--similar-from", "service"]).similarFrom).toBe("service");
    expect(parseSimilarArgs(["--name", "G", "Nirvana"]).similarFrom).toBeUndefined();
    expect(() => parseSimilarArgs(["--name", "G", "--similar-from", "x", "Nirvana"])).toThrow(/--similar-from must be one of/);
  });

  it("parses an artists source with defaults", () => {
    expect(parseSimilarArgs(["--name", "Grunge", "Nirvana", "Hole"])).toEqual({
      ignoreNever: false,
      source: {
        type: "artists",
        playlistName: "Grunge",
        artists: ["Nirvana", "Hole"],
        tracksPerSeed: 5,
        isPublic: false,
      },
      similarPerArtist: 3,
      depth: 1,
      tracksPerSimilar: 3,
      maxArtists: 100,
      yes: false,
      replaceRepeats: false,
    });
  });

  it("parses every option of an artists source", () => {
    const parsed = parseSimilarArgs([
      "--name",
      "Metal",
      "--similar",
      "5",
      "--depth",
      "2",
      "--tracks",
      "4",
      "--seed-tracks",
      "0",
      "--max-artists",
      "250",
      "--yes",
      "--replace-repeats",
      "--public",
      "--exclude-track",
      "live",
      "Metallica",
    ]);
    expect(parsed).toEqual({
      ignoreNever: false,
      source: {
        type: "artists",
        playlistName: "Metal",
        artists: ["Metallica"],
        tracksPerSeed: 0,
        isPublic: true,
      },
      similarPerArtist: 5,
      depth: 2,
      tracksPerSimilar: 4,
      maxArtists: 250,
      yes: true,
      replaceRepeats: true,
      filter: { excludeTracks: ["live"], excludeAlbums: [], excludeArtists: [] },
    });
  });

  it("parses a playlist source", () => {
    expect(parseSimilarArgs(["--playlist", "42", "--seeds", "8", "--apply"])).toEqual({
      ignoreNever: false,
      source: { type: "playlist", playlistId: qid(42), maxSeeds: 8, apply: true },
      similarPerArtist: 3,
      depth: 1,
      tracksPerSimilar: 3,
      maxArtists: 100,
      yes: false,
      replaceRepeats: false,
    });
    expect(
      parseSimilarArgs(["--playlist", "42", "--exclude-artist", "Drake"]).filter,
    ).toEqual({ excludeTracks: [], excludeAlbums: [], excludeArtists: ["Drake"] });
    expect(parseSimilarArgs(["--playlist", "42"]).source).toEqual({
      type: "playlist",
      playlistId: qid(42),
      maxSeeds: 10,
      apply: false,
    });
  });

  it("requires exactly one of --name and --playlist", () => {
    expect(() => parseSimilarArgs(["Nirvana"])).toThrow(/--name.*--playlist/);
    expect(() => parseSimilarArgs(["--name", "x", "--playlist", "1"])).toThrow(/only one/i);
  });

  it("rejects options that belong to the other source", () => {
    expect(() => parseSimilarArgs(["--name", "x", "--apply", "A"])).toThrow(/--apply/);
    expect(() => parseSimilarArgs(["--name", "x", "--seeds", "3", "A"])).toThrow(/--seeds/);
    expect(() => parseSimilarArgs(["--playlist", "1", "--seed-tracks", "2"])).toThrow(
      /--seed-tracks/,
    );
    expect(() => parseSimilarArgs(["--playlist", "1", "--public"])).toThrow(/--public/);
    expect(() => parseSimilarArgs(["--playlist", "1", "Nirvana"])).toThrow(/Nirvana/);
  });

  it("has no upper limit on --similar, --depth or --max-artists", () => {
    const parsed = parseSimilarArgs([
      "--name",
      "x",
      "--similar",
      "70",
      "--depth",
      "8",
      "--max-artists",
      "5000",
      "A",
    ]);
    expect([parsed.similarPerArtist, parsed.depth, parsed.maxArtists]).toEqual([70, 8, 5000]);
  });

  it.each([
    ["--similar", "0"],
    ["--depth", "0"],
    ["--max-artists", "0"],
    ["--tracks", "31"],
    ["--tracks", "two"],
    ["--seed-tracks", "-1"],
  ])("rejects %s %s", (flag, value) => {
    expect(() => parseSimilarArgs(["--name", "x", flag, value, "A"])).toThrow(flag);
  });

  it("rejects a bad playlist id or seed count", () => {
    expect(() => parseSimilarArgs(["--playlist", "abc"])).toThrow(/--playlist/);
    expect(() => parseSimilarArgs(["--playlist", "1", "--seeds", "0"])).toThrow(/--seeds/);
  });

  it("rejects --discs, which only the album tool has", () => {
    expect(() => parseSimilarArgs(["--name", "x", "--discs", "1", "A"])).toThrow(/--discs/);
  });
});

describe("parseCombineArgs", () => {
  it("takes the inputs in the order given, with defaults", () => {
    expect(parseCombineArgs(["--playlist", "12", "--favourites", "--playlist", "34"])).toEqual({
      sources: [
        { type: "playlist", playlistId: qid(12) },
        { type: "favourites" },
        { type: "playlist", playlistId: qid(34) },
      ],
      mode: "merge",
      order: "sequential",
      keep: "highest-quality",
      matchSongs: true,
      isPublic: false,
      apply: false,
    });
  });

  it("parses every option", () => {
    expect(
      parseCombineArgs([
        "--favorites",
        "--playlist",
        "1",
        "--mode",
        "common",
        "--order",
        "shuffle",
        "--keep",
        "first",
        "--exact-ids-only",
        "--name",
        "Both",
        "--public",
        "--apply",
      ]),
    ).toEqual({
      sources: [{ type: "favourites" }, { type: "playlist", playlistId: qid(1) }],
      mode: "common",
      order: "shuffle",
      keep: "first",
      matchSongs: false,
      playlistName: "Both",
      isPublic: true,
      apply: true,
    });
  });

  it("needs at least two inputs", () => {
    expect(() => parseCombineArgs(["--playlist", "1"])).toThrow(/at least two/);
  });

  it("rejects an input given twice", () => {
    expect(() => parseCombineArgs(["--favourites", "--favourites"])).toThrow(/only once/);
  });

  it("rejects a non-numeric playlist id", () => {
    expect(() => parseCombineArgs(["--playlist", "abc", "--favourites"])).toThrow(
      /numeric id/,
    );
  });

  it.each([
    ["--mode", "union"],
    ["--order", "random"],
    ["--keep", "newest"],
  ])("rejects an invalid %s", (flag, value) => {
    expect(() =>
      parseCombineArgs(["--playlist", "1", "--favourites", flag, value]),
    ).toThrow(new RegExp(`${flag} must be one of`));
  });

  it("rejects an empty name and unknown arguments", () => {
    expect(() => parseCombineArgs(["--playlist", "1", "--favourites", "--name", " "])).toThrow(
      /--name/,
    );
    expect(() => parseCombineArgs(["--playlist", "1", "--favourites", "--dry"])).toThrow(
      /Unknown argument/,
    );
  });
});

describe("parseStatsArgs", () => {
  it("takes one source", () => {
    expect(parseStatsArgs(["--favourites"])).toEqual({ source: { type: "favourites" }, json: false });
    expect(parseStatsArgs(["--favorites", "--json"])).toEqual({
      source: { type: "favourites" },
      json: true,
    });
    expect(parseStatsArgs(["--playlist", "12"])).toEqual({
      source: { type: "playlist", playlistId: qid(12) },
      json: false,
    });
    expect(parseStatsArgs(["--everything"])).toEqual({ source: { type: "everything" }, json: false });
  });

  it("needs exactly one source", () => {
    expect(() => parseStatsArgs([])).toThrow(/source is required/);
    expect(() => parseStatsArgs(["--favourites", "--everything"])).toThrow(/only one/);
    expect(() => parseStatsArgs(["--playlist", "x"])).toThrow(/numeric id/);
  });

  it("parses a decade playlist with its name, visibility and --apply", () => {
    expect(
      parseStatsArgs([
        "--favourites",
        "--decade-playlist",
        "1990s",
        "--name",
        "Nineties",
        "--public",
        "--apply",
      ]),
    ).toEqual({
      source: { type: "favourites" },
      json: false,
      decadePlaylist: { decade: "1990s", name: "Nineties", isPublic: true, apply: true },
    });
    expect(parseStatsArgs(["--everything", "--decade-playlist", "Unknown"]).decadePlaylist).toEqual({
      decade: "unknown",
      isPublic: false,
      apply: false,
    });
  });

  it.each(["1995", "90s", "1990", "nineties"])("rejects the decade %s", (decade) => {
    expect(() => parseStatsArgs(["--favourites", "--decade-playlist", decade])).toThrow(
      /--decade-playlist must be a decade/,
    );
  });

  it("allows --name, --public and --apply only with --decade-playlist", () => {
    expect(() => parseStatsArgs(["--favourites", "--apply"])).toThrow(
      /--apply only applies with --decade-playlist/,
    );
    expect(() => parseStatsArgs(["--favourites", "--name", "x"])).toThrow(/--name only applies/);
  });

  it("rejects unknown arguments", () => {
    expect(() => parseStatsArgs(["--favourites", "--top", "5"])).toThrow(/Unknown argument/);
  });
});

describe("parseWordPlayArgs", () => {
  const defaults = {
    ignorePunctuation: true,
    ignoreVersions: true,
    closeForms: false,
    onePerArtist: true,
    preferHires: false,
  };

  it("parses a sentence with defaults (report only)", () => {
    expect(parseWordPlayArgs(["--sentence", "a quick brown fox"])).toEqual({
      ignoreNever: false,
      request: { mode: "sentence", text: "a quick brown fox" },
      match: defaults,
      isPublic: false,
      apply: false,
    });
  });

  it("parses the sentence options", () => {
    expect(
      parseWordPlayArgs(["--sentence", "x y", "--split", "words", "--max-span", "3"]).request,
    ).toEqual({ mode: "sentence", text: "x y", split: "words", maxSpan: 3 });
  });

  it("parses contains and exact with a count", () => {
    expect(parseWordPlayArgs(["--contains", "night", "--count", "10"]).request).toEqual({
      mode: "contains",
      text: "night",
      count: 10,
    });
    expect(parseWordPlayArgs(["--exact", "home"]).request).toEqual({
      mode: "exact",
      text: "home",
    });
  });

  it("parses acrostic and A-to-Z sources", () => {
    expect(parseWordPlayArgs(["--acrostic", "QOBUZ", "--favorites"]).request).toEqual({
      mode: "acrostic",
      text: "QOBUZ",
      source: { type: "favourites" },
    });
    expect(parseWordPlayArgs(["--a-to-z", "--playlist", "42"]).request).toEqual({
      mode: "a-to-z",
      source: { type: "playlist", playlistId: qid(42) },
    });
  });

  it("parses the matching flags", () => {
    expect(
      parseWordPlayArgs([
        "--exact",
        "x",
        "--close-forms",
        "--keep-punctuation",
        "--keep-versions",
        "--allow-repeat-artists",
        "--prefer-hires",
      ]).match,
    ).toEqual({
      ignorePunctuation: false,
      ignoreVersions: false,
      closeForms: true,
      onePerArtist: false,
      preferHires: true,
    });
  });

  it("parses the destination, --apply and filters", () => {
    expect(
      parseWordPlayArgs([
        "--exact",
        "x",
        "--name",
        "Mine",
        "--public",
        "--apply",
        "--exclude-artist",
        "Drake",
      ]),
    ).toMatchObject({
      name: "Mine",
      isPublic: true,
      apply: true,
      filter: { excludeArtists: ["Drake"], excludeTracks: [], excludeAlbums: [] },
    });
    expect(parseWordPlayArgs(["--exact", "x", "--add-to", "7"]).addTo).toBe(qid(7));
  });

  it.each([
    [[], /mode is required/],
    [["--exact", "x", "--contains", "y"], /only one/],
    [["--sentence"], /requires a value/],
    [["--exact", "x", "--split", "words"], /--split does not apply/],
    [["--sentence", "x", "--count", "5"], /--count does not apply/],
    [["--sentence", "x", "--favourites"], /--favourites does not apply/],
    [["--sentence", "x", "--split", "longest"], /--split must be one of/],
    [["--sentence", "x", "--max-span", "9"], /--max-span/],
    [["--contains", "x", "--count", "0"], /--count/],
    [["--acrostic", "x"], /needs a source/],
    [["--a-to-z", "--favourites", "--playlist", "1"], /only one of --favourites/],
    [["--a-to-z", "--playlist", "abc"], /numeric id/],
    [["--exact", "x", "--add-to", "1", "--name", "y"], /--add-to/],
    [["--exact", "x", "positional"], /Unknown argument/],
  ])("rejects %j", (argv, error) => {
    expect(() => parseWordPlayArgs(argv)).toThrow(error);
  });
});

describe("parseNewReleasesArgs", () => {
  it("defaults to favourite artists, the default window, albums and EPs, report only", () => {
    expect(parseNewReleasesArgs([])).toEqual({
      ignoreNever: false,
      source: { type: "favourites" },
      include: ["album", "ep-single"],
      apply: false,
    });
  });

  it("parses the window, source, kinds and filters", () => {
    expect(
      parseNewReleasesArgs([
        "--since",
        "2026-10-01",
        "--playlist",
        "123",
        "--include",
        "albums,live",
        "--exclude-artist",
        "Drake",
      ]),
    ).toEqual({
      ignoreNever: false,
      source: { type: "playlist", playlistId: qid(123) },
      since: "2026-10-01",
      include: ["album", "live"],
      apply: false,
      filter: { excludeTracks: [], excludeAlbums: [], excludeArtists: ["Drake"] },
    });
    expect(parseNewReleasesArgs(["--days", "7"]).days).toBe(7);
  });

  it("parses a destination, written only with --apply", () => {
    expect(parseNewReleasesArgs(["--name", "Fresh", "--public"])).toMatchObject({
      target: { type: "playlist", name: "Fresh", isPublic: true },
      apply: false,
    });
    expect(parseNewReleasesArgs(["--favourite-albums", "--apply"])).toMatchObject({
      target: { type: "favourite-albums" },
      apply: true,
    });
    expect(parseNewReleasesArgs(["--favorite-albums"]).target).toEqual({
      type: "favourite-albums",
    });
  });

  it("rejects invalid or conflicting options", () => {
    const cases: Array<[string[], RegExp]> = [
      [["--since", "2026-13-01"], /--since/],
      [["--since"], /--since/],
      [["--days", "0"], /--days/],
      [["--since", "2026-10-01", "--days", "3"], /only one of/],
      [["--playlist", "abc"], /--playlist/],
      [["--include", "bootlegs"], /bootlegs/],
      [["--name"], /--name/],
      [["--name", "x", "--favourite-albums"], /one destination/],
      [["--public"], /--public/],
      [["--apply"], /destination/],
      [["--frobnicate"], /Unknown argument/],
    ];
    for (const [argv, message] of cases) {
      expect(() => parseNewReleasesArgs(argv)).toThrow(message);
    }
  });
});

describe("parseUpgradeArgs", () => {
  it("parses each source, report-only by default", () => {
    expect(parseUpgradeArgs(["--favourites"])).toEqual({
      source: { type: "favourites" },
      allowSignatureMatch: false,
      removeUnplayable: false,
      apply: false,
    });
    expect(parseUpgradeArgs(["--favorites"]).source).toEqual({ type: "favourites" });
    expect(parseUpgradeArgs(["--playlist", "42"]).source).toEqual({
      type: "playlist",
      playlistId: qid(42),
    });
    expect(parseUpgradeArgs(["--all-playlists"]).source).toEqual({ type: "all-playlists" });
  });

  it("parses the options", () => {
    expect(
      parseUpgradeArgs([
        "--all-playlists",
        "--allow-signature-match",
        "--remove-unplayable",
        "--apply",
      ]),
    ).toEqual({
      source: { type: "all-playlists" },
      allowSignatureMatch: true,
      removeUnplayable: true,
      apply: true,
    });
  });

  it("requires exactly one source", () => {
    expect(() => parseUpgradeArgs([])).toThrow(/source is required/);
    expect(() => parseUpgradeArgs(["--favourites", "--all-playlists"])).toThrow(/only one/);
  });

  it("rejects a bad playlist id and unknown arguments", () => {
    expect(() => parseUpgradeArgs(["--playlist", "abc"])).toThrow(/numeric id/);
    expect(() => parseUpgradeArgs(["--playlist"])).toThrow(/numeric id/);
    expect(() => parseUpgradeArgs(["--favourites", "--keep", "x"])).toThrow(/Unknown argument/);
  });
});

describe("playlist links for --playlist", () => {
  const link = "https://play.qobuz.com/playlist/72685925";

  it("accepts a Qobuz playlist link wherever a playlist id is typed", () => {
    expect(parseDedupeArgs(["--playlist", link]).source).toEqual({
      type: "playlist",
      playlistId: qid(72685925),
    });
    expect(parseSimilarArgs(["--playlist", link]).source).toMatchObject({
      type: "playlist",
      playlistId: qid(72685925),
    });
    expect(parseUpgradeArgs(["--playlist", link]).source).toEqual({
      type: "playlist",
      playlistId: qid(72685925),
    });
    expect(parseStatsArgs(["--playlist", link]).source).toEqual({
      type: "playlist",
      playlistId: qid(72685925),
    });
  });

  it("rejects a link to something other than a playlist", () => {
    expect(() =>
      parseDedupeArgs(["--playlist", "https://play.qobuz.com/album/abc"]),
    ).toThrow(/numeric id or a playlist link/);
  });
});

describe("playlist plan flags", () => {
  it("parses order, skip-favourites, one-copy and fit for playlist-from-artists", () => {
    const parsed = parsePlaylistArgs([
      "--name",
      "Mix",
      "--order",
      "take-turns",
      "--skip-favourites",
      "--one-copy",
      "--fit",
      "60",
      "Portishead",
    ]);
    expect(parsed.artists).toEqual(["Portishead"]);
    expect(parsed.plan).toEqual({
      order: "take-turns",
      skipFavourites: true,
      oneCopy: true,
      fitMinutes: 60,
    });
  });

  it("leaves the plan unset without plan flags", () => {
    expect(parsePlaylistArgs(["--name", "Mix", "Wire"]).plan).toBeUndefined();
  });

  it("rejects a bad order or length", () => {
    expect(() => parsePlaylistArgs(["--name", "x", "--order", "random", "A"])).toThrow(
      /--order must be one of: by-artist, take-turns, shuffle/,
    );
    expect(() => parsePlaylistArgs(["--name", "x", "--order"])).toThrow(/--order/);
    expect(() => parsePlaylistArgs(["--name", "x", "--fit", "abc", "A"])).toThrow(/minutes/);
    expect(() => parsePlaylistArgs(["--name", "x", "--fit"])).toThrow(/--fit/);
  });

  it("takes --order spread for playlist-from-artists, similar-artists, combine and jobs create (combined, smart)", () => {
    expect(parsePlaylistArgs(["--name", "x", "--order", "spread", "A"]).plan).toMatchObject({ order: "spread" });
    expect(parseSimilarArgs(["--name", "x", "--order", "spread", "A"]).plan).toMatchObject({ order: "spread" });
    expect(parseCombineArgs(["--playlist", "1", "--favourites", "--order", "spread"])).toMatchObject({ order: "spread" });
    expect(parseJobsArgs(["create", "combined", "11", "favourites", "--order", "spread", "--name", "x"])).toMatchObject({
      definition: { source: { type: "combined", order: "spread" } },
    });
    expect(parseJobsArgs(["create", "smart", "favourites", "--hires", "--order", "spread", "--name", "x"])).toMatchObject({
      definition: { source: { type: "smart", order: "spread" } },
    });
  });

  it("refuses --order spread for playlist-from-albums", () => {
    expect(() => parseAlbumArgs(["--name", "x", "--order", "spread", "A - B"])).toThrow(
      /--order must be one of: as-listed, shuffle/,
    );
  });

  it("takes as-listed or shuffle as the albums order", () => {
    const parsed = parseAlbumArgs(["--name", "x", "--order", "shuffle", "--fit", "45", "A - B"]);
    expect(parsed.entries).toEqual(["A - B"]);
    expect(parsed.plan).toEqual({ order: "shuffle", skipFavourites: false, oneCopy: false, fitMinutes: 45 });
    expect(() => parseAlbumArgs(["--name", "x", "--order", "take-turns", "A - B"])).toThrow(
      /--order must be one of: as-listed, shuffle/,
    );
  });

  it("accepts the plan flags and --skip-favourite-artists for similar-artists", () => {
    const parsed = parseSimilarArgs([
      "--playlist",
      "42",
      "--order",
      "shuffle",
      "--one-copy",
      "--skip-favourite-artists",
    ]);
    expect(parsed.plan).toEqual({ order: "shuffle", skipFavourites: false, oneCopy: true });
    expect(parsed.skipFavouriteArtists).toBe(true);
    expect(parseSimilarArgs(["--name", "x", "A"]).skipFavouriteArtists).toBeUndefined();
  });
});

describe("parseHistoryArgs", () => {
  it("lists the last 20 entries by default", () => {
    expect(parseHistoryArgs([])).toEqual({ limit: 20 });
  });

  it("takes --limit", () => {
    expect(parseHistoryArgs(["--limit", "5"])).toEqual({ limit: 5 });
  });

  it("rejects a bad limit or an unknown argument", () => {
    expect(() => parseHistoryArgs(["--limit", "0"])).toThrow(/--limit must be a whole number from 1 to 200/);
    expect(() => parseHistoryArgs(["--limit"])).toThrow(/--limit/);
    expect(() => parseHistoryArgs(["--all"])).toThrow(/Unknown argument: --all/);
  });
});

describe("parseUndoArgs", () => {
  it("undoes the latest change, as a report only, by default", () => {
    expect(parseUndoArgs([])).toEqual({ apply: false });
  });

  it("takes an entry id and --apply", () => {
    expect(parseUndoArgs(["a1b2c3d4", "--apply"])).toEqual({ id: "a1b2c3d4", apply: true });
  });

  it("rejects two ids, an odd id or an unknown flag", () => {
    expect(() => parseUndoArgs(["a1", "b2"])).toThrow(/only one entry id/);
    expect(() => parseUndoArgs(["../x"])).toThrow(/not an entry id/);
    expect(() => parseUndoArgs(["--yes"])).toThrow(/Unknown argument: --yes/);
  });
});

describe("parseJobsArgs", () => {
  it("parses jobs digest and --days, and refuses a bad number", () => {
    expect(parseJobsArgs(["digest"])).toEqual({ action: "digest" });
    expect(parseJobsArgs(["digest", "--days", "30"])).toEqual({ action: "digest", days: 30 });
    expect(parseJobsArgs(["digest", "--days", "90"])).toEqual({ action: "digest", days: 90 });
    for (const bad of ["0", "91", "2.5", "abc", ""]) {
      expect(() => parseJobsArgs(["digest", "--days", bad])).toThrow("--days must be a whole number from 1 to 90");
    }
    expect(() => parseJobsArgs(["digest", "--days"])).toThrow("--days must be a whole number from 1 to 90");
    expect(() => parseJobsArgs(["digest", "--week"])).toThrow("Unknown argument: --week");
  });

  it("parses the id actions", () => {
    expect(parseJobsArgs(["list"])).toEqual({ action: "list" });
    expect(parseJobsArgs([])).toEqual({ action: "list" });
    expect(parseJobsArgs(["show", "a1b2c3d4"])).toEqual({ action: "show", id: "a1b2c3d4" });
    expect(parseJobsArgs(["pause", "a1b2c3d4"])).toEqual({ action: "pause", id: "a1b2c3d4" });
    expect(parseJobsArgs(["resume", "a1b2c3d4"])).toEqual({ action: "resume", id: "a1b2c3d4" });
    expect(parseJobsArgs(["run", "a1b2c3d4", "--dry-run"])).toEqual({ action: "run", id: "a1b2c3d4", dryRun: true });
    expect(parseJobsArgs(["remove", "a1b2c3d4", "--delete-playlist"])).toEqual({
      action: "remove",
      id: "a1b2c3d4",
      deletePlaylist: true,
    });
  });

  it("rejects a malformed id, a missing id and an unknown action", () => {
    expect(() => parseJobsArgs(["show", "nope"])).toThrow(/job id/);
    expect(() => parseJobsArgs(["pause"])).toThrow(/job id/);
    expect(() => parseJobsArgs(["frobnicate"])).toThrow(/Unknown jobs action/);
  });

  it("parses the suggestion actions", () => {
    expect(parseJobsArgs(["suggestions", "a1b2c3d4"])).toEqual({ action: "suggestions", id: "a1b2c3d4" });
    expect(parseJobsArgs(["accept", "a1b2c3d4", "upgrade:1>2", "repair:3"])).toEqual({
      action: "accept",
      id: "a1b2c3d4",
      keys: ["upgrade:1>2", "repair:3"],
    });
    expect(parseJobsArgs(["ignore", "a1b2c3d4", "--all"])).toEqual({ action: "ignore", id: "a1b2c3d4", keys: "all" });
    expect(() => parseJobsArgs(["accept", "a1b2c3d4"])).toThrow(/--all/);
  });

  it("creates a new-releases feed with the defaults", () => {
    expect(parseJobsArgs(["create", "new-releases", "Air", "Bonobo", "--name", "Fresh"])).toEqual({
      action: "create",
      apply: false,
      kind: "new-releases",
      definition: {
        name: "Fresh",
        kind: "playlist",
        enabled: true,
        target: { type: "created", isPublic: false },
        edits: "respect",
        schedule: { every: "day", at: "06:00" },
        tidy: {},
        source: {
          type: "new-releases",
          artists: { type: "list", artists: [] },
          window: { type: "last-days", days: 30 },
          include: ["album", "ep-single"],
          hideFavourites: false,
        },
      },
      artistQueries: ["Air", "Bonobo"],
    });
  });

  it("takes every new-releases option", () => {
    const parsed = parseJobsArgs([
      "create", "new-releases", "--favourites", "--name", "Fresh", "--similar", "3",
      "--window", "since:2026-01-01", "--include", "albums", "--edits", "mirror",
      "--every", "week", "--weekday", "fri", "--at", "07:30", "--max-releases", "10",
      "--max-tracks", "100", "--fit", "90", "--public", "--hide-favourites",
      "--exclude-track", "live", "--apply",
    ]);
    expect(parsed).toMatchObject({
      action: "create",
      apply: true,
      artistQueries: [],
      definition: {
        target: { type: "created", isPublic: true },
        edits: "mirror",
        schedule: { every: "week", weekday: 5, at: "07:30" },
        shape: { maxReleases: 10, maxTracks: 100, maxMinutes: 90 },
        source: {
          artists: { type: "favourites" },
          similar: { perArtist: 3, refreshDays: 30 },
          window: { type: "since", date: "2026-01-01" },
          include: ["album"],
          hideFavourites: true,
          exclude: { excludeTracks: ["live"] },
        },
      },
    });
  });

  it("takes a playlist's artists", () => {
    expect(parseJobsArgs(["create", "new-releases", "--playlist", "42", "--name", "x"])).toMatchObject({
      definition: { source: { artists: { type: "playlist", playlistId: qid(42) } } },
    });
  });

  it("creates a combined playlist with tidy-ups, into an existing playlist", () => {
    expect(
      parseJobsArgs([
        "create", "combined", "11", "favourites", "--playlist", "12", "--mode", "common", "--order", "shuffle",
        "--into", "99", "--dedupe", "--upgrade=weekly", "--suggest", "--dedupe-keep", "first-added",
      ]),
    ).toMatchObject({
      kind: "combined",
      definition: {
        target: { type: "adopted", playlistId: qid(99) },
        source: {
          type: "combined",
          inputs: [{ type: "playlist", playlistId: qid(11) }, { type: "favourites" }, { type: "playlist", playlistId: qid(12) }],
          mode: "common",
          order: "shuffle",
        },
        tidy: { dedupe: { mode: "suggest", keep: ["first-added"] }, upgrade: { cadence: "weekly", mode: "suggest" } },
      },
    });
  });

  it("creates follow, smart, discovery and tidy jobs", () => {
    expect(parseJobsArgs(["create", "follow", "5", "--archive", "--name", "Kept"])).toMatchObject({
      definition: { source: { type: "follow", playlistId: qid(5), keepRemoved: true } },
    });
    expect(
      parseJobsArgs([
        "create", "smart", "favourites", "--hires", "--decades", "90s,2000s", "--favourited-within", "30",
        "--max-length", "4:30", "--order", "newest-favourited", "--name", "New hi-res",
      ]),
    ).toMatchObject({
      definition: {
        source: {
          type: "smart",
          from: [{ type: "favourites" }],
          rules: [
            { type: "quality", quality: "hires" },
            { type: "decades", decades: ["1990s", "2000s"] },
            { type: "favourited-within", days: 30 },
            { type: "duration", maxSeconds: 270 },
          ],
          order: "newest-favourited",
        },
      },
    });
    expect(
      parseJobsArgs(["create", "discovery", "Air", "--similar", "5", "--artists-per-rotation", "8", "--rotation", "day", "--name", "Radio"]),
    ).toMatchObject({
      artistQueries: ["Air"],
      definition: { source: { type: "discovery", seeds: { type: "list" }, similar: { perArtist: 5 }, artistsPerRotation: 8, rotation: "day" } },
    });
    expect(parseJobsArgs(["create", "tidy", "favourites", "--upgrade", "--repair", "--repair-remove"])).toMatchObject({
      definition: {
        target: { type: "favourites" },
        tidy: { upgrade: {}, repair: { action: "remove" } },
      },
    });
    const tidy = parseJobsArgs(["create", "tidy", "77", "--dedupe"]);
    expect(tidy).toMatchObject({ definition: { target: { type: "adopted", playlistId: qid(77) } } });
    expect((tidy as { definition: object }).definition).not.toHaveProperty("name");
  });

  describe("smart rule flags", () => {
    const smart = (...flags: string[]) =>
      (parseJobsArgs(["create", "smart", "favourites", "--name", "x", ...flags]) as { definition: { source: { rules: unknown[] } }; rulesFile?: string });
    const rulesOf = (...flags: string[]) => smart(...flags).definition.source.rules;

    it("takes each new flag alone", () => {
      expect(rulesOf("--explicit", "none")).toEqual([{ type: "explicit", explicit: "none" }]);
      expect(rulesOf("--explicit", "only")).toEqual([{ type: "explicit", explicit: "only" }]);
      expect(rulesOf("--released-within", "30")).toEqual([{ type: "released-within", days: 30 }]);
      expect(rulesOf("--added-within", "7")).toEqual([{ type: "added-within", days: 7 }]);
      expect(rulesOf("--title", "live")).toEqual([{ type: "title", terms: ["live"] }]);
      expect(rulesOf("--album", "/best of/")).toEqual([{ type: "album", terms: ["/best of/"] }]);
      expect(rulesOf("--in", "favourites")).toEqual([{ type: "in", inputs: [{ type: "favourites" }] }]);
      expect(rulesOf("--not-in", "12")).toEqual([{ type: "not-in", inputs: [{ type: "playlist", playlistId: qid(12) }] }]);
    });

    it("gathers a repeated --in, --not-in, --title and --album into one rule each", () => {
      expect(rulesOf("--in", "11", "--in", "favourites")).toEqual([
        { type: "in", inputs: [{ type: "playlist", playlistId: qid(11) }, { type: "favourites" }] },
      ]);
      expect(rulesOf("--title", "live", "--album", "demo", "--title", "remix", "--not-in", "5", "--not-in", "6")).toEqual([
        { type: "title", terms: ["live", "remix"] },
        { type: "album", terms: ["demo"] },
        { type: "not-in", inputs: [{ type: "playlist", playlistId: qid(5) }, { type: "playlist", playlistId: qid(6) }] },
      ]);
    });

    it("takes them together with the older flags", () => {
      expect(rulesOf("--hires", "--explicit", "none", "--released-within", "90")).toEqual([
        { type: "quality", quality: "hires" },
        { type: "explicit", explicit: "none" },
        { type: "released-within", days: 90 },
      ]);
    });

    it("refuses a bad value for each", () => {
      expect(() => smart("--explicit", "yes")).toThrow(/--explicit must be one of only, none/);
      expect(() => smart("--released-within", "0")).toThrow(/--released-within/);
      expect(() => smart("--added-within", "x")).toThrow(/--added-within/);
      expect(() => smart("--in", "nonsense")).toThrow(/--in must be/);
      expect(() => smart("--not-in", "nonsense")).toThrow(/--not-in must be/);
      expect(() => smart("--title", "/(/")).toThrow(/--title/);
      expect(() => smart("--album", " ")).toThrow(/--album/);
    });

    it("refuses --rules given twice", () => {
      expect(() => smart("--rules", "a.json", "--rules", "b.json")).toThrow("--rules may be given once");
    });

    it("refuses them on other kinds of job", () => {
      expect(() => parseJobsArgs(["create", "combined", "1", "2", "--explicit", "none", "--name", "x"])).toThrow(/does not apply/);
      expect(() => parseJobsArgs(["create", "follow", "5", "--rules", "r.json", "--name", "x"])).toThrow(/does not apply/);
    });

    it("takes --rules as a file, with the other flags of the kind, and no rule flag", () => {
      const parsed = smart("--rules", "rules.json", "--order", "shuffle", "--never-list", "ignore");
      expect(parsed.rulesFile).toBe("rules.json");
      expect(parsed.definition.source).toMatchObject({ type: "smart", order: "shuffle", never: "ignore", rules: [] });
      for (const flag of [["--hires"], ["--decades", "90s"], ["--min-length", "3:00"], ["--explicit", "none"], ["--in", "5"], ["--title", "a"]]) {
        expect(() => smart("--rules", "rules.json", ...flag)).toThrow("--rules replaces the rule flags; give one or the other");
        expect(() => smart(...flag, "--rules", "rules.json")).toThrow("--rules replaces the rule flags; give one or the other");
      }
    });
  });

  it("rejects bad create input", () => {
    expect(() => parseJobsArgs(["create", "new-releases", "Air"])).toThrow(/--name/);
    expect(() => parseJobsArgs(["create", "new-releases", "--name", "x"])).toThrow(/artists/);
    expect(() => parseJobsArgs(["create", "new-releases", "Air", "--favourites", "--name", "x"])).toThrow(/one source/);
    expect(() => parseJobsArgs(["create", "radio", "--name", "x"])).toThrow(/new-releases/);
    expect(() => parseJobsArgs(["create", "new-releases", "Air", "--name", "x", "--similar", "0"])).toThrow(/--similar/);
    expect(() => parseJobsArgs(["create", "new-releases", "Air", "--name", "x", "--at", "6"])).toThrow(/--at/);
    expect(() => parseJobsArgs(["create", "new-releases", "Air", "--name", "x", "--weekday", "someday"])).toThrow(/--weekday/);
    expect(() => parseJobsArgs(["create", "new-releases", "Air", "--name", "x", "--every", "month"])).toThrow(/--every/);
    expect(() => parseJobsArgs(["create", "follow", "5", "--hires", "--name", "x"])).toThrow(/does not apply/);
    expect(() => parseJobsArgs(["create", "smart", "favourites", "--name", "x"])).toThrow(/rule/);
    expect(() => parseJobsArgs(["create", "tidy", "favourites"])).toThrow(/--dedupe/);
    expect(() => parseJobsArgs(["create", "tidy", "5", "--dedupe", "--into", "6"])).toThrow(/--into/);
    expect(() => parseJobsArgs(["create", "follow", "5", "6", "--name", "x"])).toThrow(/one playlist/);
    expect(() => parseJobsArgs(["create", "tidy", "5", "--dedupe=daily"])).toThrow(/--dedupe/);
  });
});

describe("parseWindow", () => {
  it("reads the three kinds of window", () => {
    expect(parseWindow("last-days:14")).toEqual({ type: "last-days", days: 14 });
    expect(parseWindow("since:2026-01-31")).toEqual({ type: "since", date: "2026-01-31" });
    expect(parseWindow("latest:2")).toEqual({ type: "latest-per-artist", count: 2 });
  });

  it.each(["last-days:0", "since:2026-02-30", "latest:x", "forever", ""])("rejects %j", (raw) => {
    expect(() => parseWindow(raw)).toThrow(/--window/);
  });
});

describe("driver commands' arguments", () => {
  it("parses run-due, serve, schedule and login", () => {
    expect(parseRunDueArgs([])).toEqual({ dryRun: false });
    expect(parseRunDueArgs(["--dry-run"])).toEqual({ dryRun: true });
    expect(parseServeArgs([])).toEqual({});
    expect(parseServeArgs(["--no-open", "--port", "8123"])).toEqual({ open: false, port: 8123 });
    expect(parseServeArgs(["--port", "5000", "--no-open"])).toEqual({ open: false, port: 5000 });
    expect(parseScheduleArgs(["print", "--systemd"])).toEqual({ target: "systemd" });
    expect(parseLoginArgs(["--print-url"])).toEqual({ printUrl: true, service: "qobuz" });
    expect(parseLoginArgs([])).toEqual({ printUrl: false, service: "qobuz" });
  });

  it("rejects bad driver arguments", () => {
    expect(() => parseRunDueArgs(["--now"])).toThrow(/Unknown argument/);
    expect(() => parseServeArgs(["--port", "0"])).toThrow(/--port/);
    expect(() => parseScheduleArgs(["print"])).toThrow(/one of/);
    expect(() => parseScheduleArgs(["print", "--cron", "--systemd"])).toThrow(/one of/);
    expect(() => parseScheduleArgs(["install", "--cron"])).toThrow(/schedule print/);
  });
});

describe("parseRemoveArtistsArgs", () => {
  it("takes playlists (ids or links, each once), artists and flags in any order", () => {
    expect(
      parseRemoveArtistsArgs([
        "Portishead",
        "--playlist",
        "5",
        "--playlist",
        "https://play.qobuz.com/playlist/6",
        "--playlist",
        "5",
        "/^the /",
        "--include-guests",
        "--apply",
      ]),
    ).toEqual({
      playlists: { type: "some", ids: [qid(5), qid(6)] },
      artists: ["Portishead", "/^the /"],
      includeGuests: true,
      apply: true,
      never: false,
    });
    expect(parseRemoveArtistsArgs(["--all-playlists"])).toEqual({
      playlists: { type: "all" },
      artists: [],
      includeGuests: false,
      apply: false,
      never: false,
    });
  });

  it("refuses no playlists, both kinds, bad ids and unknown options", () => {
    expect(() => parseRemoveArtistsArgs(["A"])).toThrow(/Playlists are required/);
    expect(() => parseRemoveArtistsArgs(["--all-playlists", "--playlist", "5"])).toThrow(/not both/);
    expect(() => parseRemoveArtistsArgs(["--playlist", "x"])).toThrow(/numeric id/);
    expect(() => parseRemoveArtistsArgs(["--playlist"])).toThrow(/numeric id/);
    expect(() => parseRemoveArtistsArgs(["--all-playlists", "--force"])).toThrow(/Unknown argument/);
  });
});

describe("parseLoginArgs with a service", () => {
  it("signs in to Qobuz unless another is named", () => {
    expect(parseLoginArgs([])).toEqual({ printUrl: false, service: "qobuz" });
    expect(parseLoginArgs(["tidal", "--print-url"])).toEqual({ printUrl: true, service: "tidal" });
    expect(() => parseLoginArgs(["deezer"])).toThrow(/Unknown argument: deezer/);
    expect(() => parseLoginArgs(["tidal", "spotify"])).toThrow(/one service/);
  });

  it("takes the client id of the user's app", () => {
    expect(parseLoginArgs(["spotify", "--client-id", "abc"])).toEqual({ printUrl: false, service: "spotify", clientId: "abc" });
    expect(() => parseLoginArgs(["spotify", "--client-id"])).toThrow(/--client-id/);
  });
});

describe("parseCopyArgs", () => {
  it("copies a playlist or the favourites to another service, as a report unless applied", () => {
    expect(parseCopyArgs(["--playlist", "tidal:abc", "--to", "spotify"])).toEqual({
      source: { type: "playlist", playlistId: "tidal:abc" },
      to: "spotify",
      apply: false,
      acceptLikely: false,
    });
    expect(parseCopyArgs(["--favourites", "--from", "tidal", "--to", "qobuz", "--name", "Mine", "--apply", "--accept-likely"])).toEqual({
      source: { type: "favourites", service: "tidal" },
      to: "qobuz",
      name: "Mine",
      apply: true,
      acceptLikely: true,
    });
  });

  it.each([
    [["--to", "tidal"]],
    [["--playlist", "5"]],
    [["--playlist", "5", "--to", "qobuz"]],
    [["--favourites", "--to", "tidal"]],
    [["--playlist", "5", "--to", "deezer"]],
    [["--playlist", "x y", "--to", "tidal"]],
  ])("refuses %j", (argv) => {
    expect(() => parseCopyArgs(argv)).toThrow();
  });
});

describe("unknown options in commands with positional arguments", () => {
  it("playlist-from-artists rejects a mistyped or unsupported option instead of taking it as an artist", () => {
    expect(() => parsePlaylistArgs(["--name", "X", "--publc", "Abba"])).toThrow('Unknown option "--publc"');
    expect(() => parsePlaylistArgs(["--name", "X", "--apply", "Abba"])).toThrow('Unknown option "--apply"');
    expect(() => parsePlaylistArgs(["--name", "X", "--tracks=5", "Abba"])).toThrow('Unknown option "--tracks=5"');
  });

  it("keeps single-dash and plain values as artists", () => {
    expect(parsePlaylistArgs(["--name", "X", "-M-", "Abba"]).artists).toEqual(["-M-", "Abba"]);
  });

  it("a bare -- makes everything after it positional", () => {
    expect(parsePlaylistArgs(["--name", "X", "--", "--weird", "--public"])).toMatchObject({
      artists: ["--weird", "--public"],
      isPublic: false,
    });
  });

  it("a value-taking option does not swallow the next option", () => {
    expect(() => parsePlaylistArgs(["--name", "--public", "Abba"])).toThrow("--name requires a value");
    expect(() => parsePlaylistArgs(["--name"])).toThrow("--name requires a value");
    expect(() => parsePlaylistArgs(["--name", "X", "--tracks", "--public"])).toThrow("--tracks requires a value");
  });

  it("playlist-from-albums and import apply the same rule", () => {
    expect(() => parseAlbumArgs(["--name", "X", "--prefr", "a"])).toThrow('Unknown option "--prefr"');
    expect(() => parseAlbumArgs(["--name", "--public", "A - B"])).toThrow("--name requires a value");
    expect(parseAlbumArgs(["--name", "X", "--", "--A - B"]).entries).toEqual(["--A - B"]);
    expect(() => parseImportArgs(["--favourites", "--aply", "f.csv"])).toThrow('Unknown option "--aply"');
    expect(parseImportArgs(["--favourites", "--", "--f.csv"]).file).toBe("--f.csv");
  });
});

describe("global flags stop at --", () => {
  it("--loglevel after -- is a value, not the option", () => {
    expect(extractLogLevel(["x", "--", "--loglevel=debug"])).toEqual({
      level: "info",
      rest: ["x", "--", "--loglevel=debug"],
    });
    expect(extractLogLevel(["--loglevel=debug", "--", "a"]).level).toBe("debug");
  });
});

describe("parseSettingsArgs", () => {
  it("refuses an unknown listenbrainz word", () => expect(() => parseSettingsArgs(["listenbrainz", "maybe"])).toThrow("Use settings listenbrainz [on | <token> | check | off | clear-cache]"));
  it("refuses extra listenbrainz words", () => expect(() => parseSettingsArgs(["listenbrainz", "on", "x"])).toThrow(/settings listenbrainz/));
  it("refuses an unknown musicbrainz word", () => expect(() => parseSettingsArgs(["musicbrainz", "check"])).toThrow("Use settings musicbrainz [on | off | clear-cache]"));
  it("refuses a lastfm name without a key", () => expect(() => parseSettingsArgs(["lastfm", "rj"])).toThrow(/settings lastfm/));

  it.each([
    [[], { action: "show" }],
    [["never", "add", "Drake", "Nick Cave"], { action: "never-add", kind: "artists", terms: ["Drake", "Nick Cave"] }],
    [["never", "add", "--track", "karaoke"], { action: "never-add", kind: "tracks", terms: ["karaoke"] }],
    [["never", "remove", "--album", "Greatest Hits"], { action: "never-remove", kind: "albums", terms: ["Greatest Hits"] }],
    [["never", "add", "--artist", "/weird/"], { action: "never-add", kind: "artists", terms: ["/weird/"] }],
    [["never", "clear"], { action: "never-clear" }],
    [["offer-never", "off"], { action: "offer-never", on: false }],
    [["never-in-managed", "on"], { action: "never-in-managed", on: true }],
    [["default", "keep", "first-added,highest-quality"], { action: "default", change: { keep: ["first-added", "highest-quality"] } }],
    [["default", "keep", "oldest"], { action: "default", change: { keep: ["oldest"] } }],
    [["default", "keep", "none"], { action: "default", change: { keep: [] } }],
    [["default", "public", "on"], { action: "default", change: { publicPlaylists: true } }],
    [["default", "public", "off"], { action: "default", change: { publicPlaylists: false } }],
    [["default", "fit", "60"], { action: "default", change: { fitMinutes: 60 } }],
    [["default", "fit", "none"], { action: "default", change: { fitMinutes: null } }],
    [["default", "service", "tidal"], { action: "default", change: { service: "tidal" } }],
    [["default", "service", "none"], { action: "default", change: { service: null } }],
    [["default", "similar-from", "lastfm"], { action: "default", change: { similarFrom: "lastfm" } }],
    [["default", "suggest-from", "listenbrainz"], { action: "default", change: { suggestFrom: "listenbrainz" } }],
    [["default", "tracks-per-artist", "5"], { action: "default", change: { tracksPerArtist: 5 } }],
    [["default", "tracks-per-artist", "none"], { action: "default", change: { tracksPerArtist: null } }],
    [["default", "suggest-count", "40"], { action: "default", change: { suggestCount: 40 } }],
    [["default", "suggest-seeds", "all"], { action: "default", change: { suggestSeeds: "all" } }],
    [["default", "suggest-seeds", "250"], { action: "default", change: { suggestSeeds: 250 } }],
    [["default", "suggest-seeds", "none"], { action: "default", change: { suggestSeeds: null } }],
    [["default", "new-releases-days", "14"], { action: "default", change: { newReleasesDays: 14 } }],
    [["default", "new-releases-include", "albums,live"], { action: "default", change: { newReleasesInclude: ["album", "live"] } }],
    [["default", "new-releases-include", "none"], { action: "default", change: { newReleasesInclude: null } }],
    [["default", "discovery-artists", "20"], { action: "default", change: { discoveryArtists: 20 } }],
    [["default", "discovery-tracks", "none"], { action: "default", change: { discoveryTracksPerArtist: null } }],
    [["lastfm"], { action: "lastfm-show" }],
    [["lastfm", "rj", "a".repeat(32)], { action: "lastfm-set", username: "rj", apiKey: "a".repeat(32) }],
    [["lastfm", "off"], { action: "lastfm-off" }],
    [["lastfm", "check"], { action: "lastfm-check" }],
    [["lastfm", "clear-cache"], { action: "lastfm-clear-cache" }],
    [["listenbrainz"], { action: "listenbrainz-show" }],
    [["listenbrainz", "on"], { action: "listenbrainz-on" }],
    [["listenbrainz", "12345678-1234-1234-1234-123456789abc"], { action: "listenbrainz-on", token: "12345678-1234-1234-1234-123456789abc" }],
    [["listenbrainz", "check"], { action: "listenbrainz-check" }],
    [["listenbrainz", "off"], { action: "listenbrainz-off" }],
    [["listenbrainz", "clear-cache"], { action: "listenbrainz-clear-cache" }],
    [["musicbrainz"], { action: "musicbrainz-show" }],
    [["musicbrainz", "on"], { action: "musicbrainz-on" }],
    [["musicbrainz", "off"], { action: "musicbrainz-off" }],
    [["musicbrainz", "clear-cache"], { action: "musicbrainz-clear-cache" }],
  ])("parseSettingsArgs(%j)", (argv, expected) => expect(parseSettingsArgs(argv)).toEqual(expected));

  it.each([
    [["never", "add"], /at least one term/],
    [["never", "add", "--track", "--album", "x"], /only one of --artist, --track and --album/],
    [["never", "add", "--track", "/(/"], /Invalid exclude pattern/],
    [["never", "frob"], /settings never add, remove or clear/],
    [["offer-never", "maybe"], /on or off/],
    [["never-in-managed"], /on or off/],
    [["colour", "blue"], /Unknown settings action: colour/],
    [["default"], /settings default needs one of: keep, public, fit, service/],
    [["default", "colour", "x"], /settings default needs one of: keep, public, fit, service/],
    [["default", "keep"], /settings default keep needs one or two of: first-added, .*, or none/],
    [["default", "keep", "best"], /settings default keep needs one or two of: first-added, .*, or none/],
    [["default", "keep", "oldest,newest,last-added"], /one or two of/],
    [["default", "keep", "oldest,oldest"], /one or two of/],
    [["default", "public", "maybe"], /settings default public takes on or off/],
    [["default", "public"], /settings default public takes on or off/],
    [["default", "fit"], /settings default fit needs a number of minutes from 1 to 1440, or none/],
    [["default", "fit", "0"], /from 1 to 1440, or none/],
    [["default", "fit", "1441"], /from 1 to 1440, or none/],
    [["default", "fit", "1.5"], /from 1 to 1440, or none/],
    [["default", "fit", "abc"], /from 1 to 1440, or none/],
    [["default", "service", "napster"], /settings default service needs one of: qobuz, tidal, spotify, or none/],
    [["default", "service"], /settings default service needs one of: qobuz, tidal, spotify, or none/],
    [["default", "similar-from", "deezer"], /settings default similar-from needs one of: service, qobuz, tidal, lastfm, listenbrainz/],
    [["default", "suggest-from", "x"], /settings default suggest-from needs one of: lastfm, listenbrainz/],
    [["default", "fit", "60", "extra"], /from 1 to 1440, or none/],
    [["default", "tracks-per-artist", "0"], /settings default tracks-per-artist needs a whole number from 1 to 100, or none/],
    [["default", "suggest-count", "101"], /settings default suggest-count needs a whole number from 1 to 100, or none/],
    [["default", "new-releases-days", "366"], /from 1 to 365, or none/],
    [["default", "discovery-artists", "51"], /from 1 to 50, or none/],
    [["default", "discovery-tracks", "11"], /from 1 to 10, or none/],
    [["default", "discovery-tracks"], /from 1 to 10, or none/],
    [["default", "suggest-seeds", "75"], /settings default suggest-seeds needs one of: 50, 100, 250, 500, all, or none/],
    [["default", "new-releases-include", "movies"], /Unknown release kind/],
    [["default", "new-releases-include"], /needs a list of kinds/],
  ])("parseSettingsArgs(%j) throws", (argv, message) => expect(() => parseSettingsArgs(argv)).toThrow(message));
});

describe("--no-never-list", () => {
  const parsers: Array<[string, (argv: string[]) => { ignoreNever: boolean; filter?: unknown }, string[]]> = [
    ["playlist-from-artists", parsePlaylistArgs, ["--name", "x", "A"]],
    ["playlist-from-albums", parseAlbumArgs, ["--name", "x", "A - B"]],
    ["similar-artists", parseSimilarArgs, ["--name", "x", "A"]],
    ["word-play", parseWordPlayArgs, ["--sentence", "a b"]],
    ["new-releases", parseNewReleasesArgs, []],
  ];

  it.each(parsers)("%s takes it without counting it as a filter", (_name, parse, base) => {
    const parsed = parse([...base, "--no-never-list"]);
    expect(parsed.ignoreNever).toBe(true);
    expect(parsed.filter).toBeUndefined();
  });

  it.each(parsers)("%s defaults ignoreNever to false", (_name, parse, base) => {
    expect(parse(base).ignoreNever).toBe(false);
  });

  it("is not a flag of jobs create", () => {
    expect(() => parseJobsArgs(["create", "new-releases", "--name", "x", "--no-never-list"])).toThrow(
      /Unknown argument: --no-never-list/,
    );
  });
});

describe("jobs create --never-list", () => {
  const create = (kind: string, ...more: string[]) => parseJobsArgs(["create", kind, ...more, "--name", "x"]);
  const sourceOf = (parsed: unknown) => (parsed as { definition: { source: unknown } }).definition.source;

  it("takes apply|ignore for new-releases, smart and discovery", () => {
    for (const choice of ["apply", "ignore"]) {
      expect(sourceOf(create("new-releases", "Air", "--never-list", choice))).toMatchObject({ never: choice });
      expect(sourceOf(create("smart", "--favourites", "--hires", "--never-list", choice))).toMatchObject({ never: choice });
      expect(sourceOf(create("discovery", "Air", "--never-list", choice))).toMatchObject({ never: choice });
    }
    expect(sourceOf(create("new-releases", "Air"))).not.toHaveProperty("never");
  });

  it("refuses it for combined and follow", () => {
    expect(() => create("combined", "1", "2", "--never-list", "apply")).toThrow(
      /--never-list applies only to new-releases, smart and discovery/,
    );
    expect(() => create("follow", "1", "--never-list", "apply")).toThrow(
      /--never-list applies only to new-releases, smart and discovery/,
    );
  });

  it("refuses --never-list sometimes", () => {
    expect(() => create("new-releases", "Air", "--never-list", "sometimes")).toThrow(
      /--never-list must be one of: apply, ignore/,
    );
  });
});

describe("parseRemoveArtistsArgs --never", () => {
  it("is false by default and true when given", () => {
    expect(parseRemoveArtistsArgs(["--all-playlists", "A"]).never).toBe(false);
    expect(parseRemoveArtistsArgs(["--all-playlists", "A", "--never"]).never).toBe(true);
  });
});

describe("parseNotifyArgs", () => {
  it.each([
    [[], { action: "show" }],
    [["add", "ntfy", "https://ntfy.sh/t", "--token", "tk"], { action: "add", channel: { type: "ntfy", url: "https://ntfy.sh/t", token: "tk" } }],
    [["add", "gotify", "http://nas:8080", "--token", "k"], { action: "add", channel: { type: "gotify", url: "http://nas:8080", token: "k" } }],
    [["add", "discord", "https://discord.com/api/webhooks/1/x"], { action: "add", channel: { type: "discord", url: "https://discord.com/api/webhooks/1/x" } }],
    [["add", "webhook", "https://e.org/h", "--header", "X-Key: v", "--header", "X-B:w"], { action: "add", channel: { type: "webhook", url: "https://e.org/h", headers: { "X-Key": "v", "X-B": "w" } } }],
    [["add", "desktop"], { action: "add", channel: { type: "desktop" } }],
    [["remove", "a1b2c3d4"], { action: "remove", id: "a1b2c3d4" }],
    [["events", "sign-in", "off"], { action: "events", change: { signIn: false } }],
    [["events", "changes", "on"], { action: "events", change: { changes: true } }],
    [["events", "digest", "on"], { action: "events", change: { digest: true } }],
    [["events", "outside", "on"], { action: "events", change: { outside: true } }],
    [["test"], { action: "test" }],
    [["test", "a1b2c3d4"], { action: "test", id: "a1b2c3d4" }],
  ])("parseNotifyArgs(%j)", (argv, expected) => expect(parseNotifyArgs(argv)).toEqual(expected));

  it.each([
    [["add"], /notify add ntfy, gotify, discord, webhook or desktop/],
    [["add", "ntfy"], /an address/],
    [["add", "webhook", "https://e.org", "--header", "nocolon"], /--header takes "Name: value"/],
    [["events", "noise", "on"], /changes, failures, sign-in, conflicts, digest or outside/],
    [["events", "constructor", "on"], /changes, failures, sign-in, conflicts, digest or outside/],
    [["events", "__proto__", "on"], /changes, failures, sign-in, conflicts, digest or outside/],
    [["events", "toString", "off"], /changes, failures, sign-in, conflicts, digest or outside/],
    [["events", "changes", "maybe"], /on or off/],
    [["frob"], /Unknown notify action: frob/],
  ])("parseNotifyArgs(%j) throws", (argv, message) => expect(() => parseNotifyArgs(argv)).toThrow(message));

  it("takes --token= and --header= as the spaced forms", () => {
    expect(parseNotifyArgs(["add", "ntfy", "https://ntfy.sh/t", "--token=tk"])).toEqual(parseNotifyArgs(["add", "ntfy", "https://ntfy.sh/t", "--token", "tk"]));
    expect(parseNotifyArgs(["add", "webhook", "https://e.org/h", "--header=X-Key: v"])).toEqual(
      parseNotifyArgs(["add", "webhook", "https://e.org/h", "--header", "X-Key: v"]),
    );
  });

  it("names only the flag of an unknown argument", () => {
    let message = "";
    try {
      parseNotifyArgs(["add", "ntfy", "https://ntfy.sh/t", "--tokn=sekret"]);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("--tokn");
    expect(message).not.toContain("sekret");
  });

  it("does not echo a token or header value in its errors", () => {
    expect(() => parseNotifyArgs(["add", "discord", "https://d.example/x", "--token", "sekret"])).toThrow(/^(?!.*sekret)/);
    expect(() => parseNotifyArgs(["add", "webhook", "https://e.org", "--header", "sekretvalue"])).toThrow(/^(?!.*sekretvalue)/);
  });
});

describe("jobs create --notify", () => {
  const create = (...more: string[]) => parseJobsArgs(["create", "follow", "1", "--name", "x", ...more]);
  const definition = (parsed: unknown) => (parsed as { definition: Record<string, unknown> }).definition;

  it("takes failures and off, and leaves the key out for changes or nothing", () => {
    expect(definition(create("--notify", "failures"))).toMatchObject({ notify: "failures" });
    expect(definition(create("--notify", "off"))).toMatchObject({ notify: "off" });
    expect(definition(create("--notify", "changes"))).not.toHaveProperty("notify");
    expect(definition(create())).not.toHaveProperty("notify");
  });

  it("refuses anything else", () => {
    expect(() => create("--notify", "loudly")).toThrow(/--notify must be one of changes, failures, off/);
  });
});

describe("parseSplitArgs", () => {
  it.each([
    [["--playlist", "12345678", "--by", "decade"], { by: { way: "decade" } }],
    [["--favourites", "--by", "artist"], { by: { way: "artist", top: 10, rest: true } }],
    [["--favourites", "--by", "artist", "--top", "5", "--no-rest"], { by: { way: "artist", top: 5, rest: false } }],
    [["--favourites", "--by", "length", "--minutes", "80"], { by: { way: "length", minutes: 80 } }],
    [
      ["--favourites", "--by", "count", "--tracks", "100", "--name-template", "{name} {n}", "--public", "--yes", "--apply"],
      { by: { way: "count", tracks: 100 }, template: "{name} {n}", isPublic: true, yes: true, apply: true },
    ],
  ])("parseSplitArgs(%j)", (argv, expected) => {
    expect(parseSplitArgs(argv)).toMatchObject(expected);
  });

  it.each([
    [["--by", "decade"], /--favourites or --playlist/],
    [["--favourites", "--playlist", "1", "--by", "decade"], /not both/],
    [["--favourites"], /--by is required/],
    [["--favourites", "--by", "mood"], /--by must be one of: decade, genre, artist, year-added, quality, length, count/],
    [["--favourites", "--by", "length"], /--minutes is required with --by length/],
    [["--favourites", "--by", "decade", "--minutes", "80"], /--minutes goes with --by length/],
    [["--favourites", "--by", "count"], /--tracks is required with --by count/],
    [["--favourites", "--by", "decade", "--tracks", "5"], /--tracks goes with --by count/],
    [["--favourites", "--by", "decade", "--top", "3"], /--top goes with --by artist/],
    [["--favourites", "--by", "decade", "--no-rest"], /--no-rest goes with --by artist/],
    [["--favourites", "--by", "artist", "--top", "0"], /--top must be a whole number from 1 to 50/],
    [["--favourites", "--by", "length", "--minutes", "1441"], /--minutes must be a whole number from 1 to 1440/],
    [["--favourites", "--by", "count", "--tracks", "x"], /--tracks must be a whole number from 1 to 10000/],
    [["--favourites", "--by", "decade", "--wat"], /Unknown argument: --wat/],
  ])("parseSplitArgs(%j) throws", (argv, message) => {
    expect(() => parseSplitArgs(argv)).toThrow(message);
  });
});

describe("parseBackupArgs", () => {
  it.each([
    [[], { action: "show" }],
    [["set", "--dir", "/b"], { action: "set", change: { directory: "/b" } }],
    [["set", "--keep", "30", "--every", "week", "--weekday", "0", "--at", "03:30"], { action: "set", change: { keep: 30, every: "week", weekday: 0, at: "03:30" } }],
    [["off"], { action: "off" }],
    [["now"], { action: "now" }],
  ])("parseBackupArgs(%j)", (argv, expected) => {
    expect(parseBackupArgs(argv)).toEqual(expected);
  });

  it.each([
    [["set"], /nothing to change/],
    [["set", "--keep", "0"], /--keep must be a whole number from 1 to 365/],
    [["set", "--every", "hour"], /--every must be day or week/],
    [["set", "--at", "4"], /--at must be a time such as 04:00/],
    [["set", "--weekday", "7"], /--weekday must be 0 \(Sunday\) to 6/],
    [["frob"], /Unknown backup action: frob/],
  ])("parseBackupArgs(%j) throws", (argv, message) => {
    expect(() => parseBackupArgs(argv)).toThrow(message);
  });
});

describe("parseHealthArgs", () => {
  it("reports only by default", () => {
    expect(parseHealthArgs([])).toEqual({ isPublic: false, apply: false });
  });

  it("accepts each fix, with its options", () => {
    expect(parseHealthArgs(["--orphans-playlist"])).toEqual({ fix: "orphans-playlist", isPublic: false, apply: false });
    expect(parseHealthArgs(["--orphans-playlist", "--name", "Loose", "--public", "--apply"])).toEqual({
      fix: "orphans-playlist",
      name: "Loose",
      isPublic: true,
      apply: true,
    });
    expect(parseHealthArgs(["--favourite-albums", "--apply"])).toEqual({ fix: "favourite-albums", isPublic: false, apply: true });
    expect(parseHealthArgs(["--favorite-albums"])).toMatchObject({ fix: "favourite-albums" });
    expect(parseHealthArgs(["--follow-artists"])).toMatchObject({ fix: "follow-artists", apply: false });
  });

  it("refuses two fixes", () => {
    expect(() => parseHealthArgs(["--favourite-albums", "--follow-artists"])).toThrow(
      "Give one of --orphans-playlist, --favourite-albums or --follow-artists.",
    );
  });

  it("refuses --name and --public without --orphans-playlist", () => {
    expect(() => parseHealthArgs(["--name", "x"])).toThrow("--name only applies with --orphans-playlist");
    expect(() => parseHealthArgs(["--follow-artists", "--public"])).toThrow("--public only applies with --orphans-playlist");
  });

  it("refuses --apply without a fix", () => {
    expect(() => parseHealthArgs(["--apply"])).toThrow(
      "--apply needs one of --orphans-playlist, --favourite-albums or --follow-artists",
    );
  });

  it("refuses a missing name, a positional argument and unknown flags", () => {
    expect(() => parseHealthArgs(["--orphans-playlist", "--name"])).toThrow("--name requires a playlist name");
    expect(() => parseHealthArgs(["extra"])).toThrow("Unknown argument: extra");
    expect(() => parseHealthArgs(["--nope"])).toThrow("Unknown argument: --nope");
  });
});

describe("parseDoctorArgs", () => {
  it("takes --offline, and nothing else", () => {
    expect(parseDoctorArgs([])).toEqual({ offline: false });
    expect(parseDoctorArgs(["--offline"])).toEqual({ offline: true });
    expect(() => parseDoctorArgs(["--online"])).toThrow(/Unknown argument: --online/);
    expect(() => parseDoctorArgs(["now"])).toThrow(/Unknown argument: now/);
  });
});

describe("parseSnapshotsArgs", () => {
  it.each([
    [[], { action: "show" }],
    [["show"], { action: "show" }],
    [["on"], { action: "on" }],
    [["on", "--at", "03:15"], { action: "on", at: "03:15" }],
    [["off"], { action: "off" }],
    [["now"], { action: "now" }],
    [["forget"], { action: "forget", yes: false }],
    [["forget", "--yes"], { action: "forget", yes: true }],
    [["list"], { action: "list" }],
    [["list", "123"], { action: "list", list: { kind: "playlist", id: "qobuz:123" } }],
    [["list", "favourites"], { action: "list", list: { kind: "favourite-tracks" } }],
    [["list", "favorites", "--service", "tidal"], { action: "list", list: { kind: "favourite-tracks", service: "tidal" } }],
    [["list", "--service", "qobuz", "favourite-albums"], { action: "list", list: { kind: "favourite-albums", service: "qobuz" } }],
    [["list", "favourite-artists"], { action: "list", list: { kind: "favourite-artists" } }],
    [["diff", "123"], { action: "diff", list: { kind: "playlist", id: "qobuz:123" } }],
    [["diff", "123", "1"], { action: "diff", list: { kind: "playlist", id: "qobuz:123" }, from: "1" }],
    [["diff", "123", "2", "0"], { action: "diff", list: { kind: "playlist", id: "qobuz:123" }, from: "2", to: "0" }],
    [["diff", "favourites", "2026-03-01", "--service", "tidal"], { action: "diff", list: { kind: "favourite-tracks", service: "tidal" }, from: "2026-03-01" }],
    [["restore", "123"], { action: "restore", list: { kind: "playlist", id: "qobuz:123" }, apply: false }],
    [["restore", "123", "1", "--apply"], { action: "restore", list: { kind: "playlist", id: "qobuz:123" }, version: "1", apply: true }],
    [["restore", "--apply", "123", "2026-03-01"], { action: "restore", list: { kind: "playlist", id: "qobuz:123" }, version: "2026-03-01", apply: true }],
    [["restore", "123", "--as-new"], { action: "restore", list: { kind: "playlist", id: "qobuz:123" }, apply: false, asNew: {} }],
    [["restore", "123", "--as-new", "--name", "Copy of mix", "--apply"], { action: "restore", list: { kind: "playlist", id: "qobuz:123" }, apply: true, asNew: { name: "Copy of mix" } }],
    [["restore", "favourites", "--service", "tidal", "3"], { action: "restore", list: { kind: "favourite-tracks", service: "tidal" }, version: "3", apply: false }],
  ])("parseSnapshotsArgs(%j)", (argv, expected) => {
    expect(parseSnapshotsArgs(argv)).toEqual(expected);
  });

  it.each([
    [["on", "--at", "25:00"], /--at must be a time/],
    [["on", "--at"], /requires a value|needs a value|--at/],
    [["on", "--every", "week"], /Unknown argument/],
    [["off", "now"], /takes no arguments/],
    [["now", "x"], /takes no arguments/],
    [["forget", "--no"], /Unknown argument|takes only --yes/],
    [["show", "x"], /takes no arguments/],
    [["list", "not a playlist"], /not a playlist id or link/],
    [["list", "favourites", "extra"], /one playlist/],
    [["list", "123", "--service", "tidal"], /--service applies to the favourites lists/],
    [["list", "favourites", "--service", "nowhere"], /--service must be qobuz, tidal or spotify/],
    [["diff"], /needs a playlist/],
    [["diff", "123", "1", "2", "3"], /at most two versions/],
    [["restore"], /needs a playlist/],
    [["restore", "123", "1", "2"], /at most one version/],
    [["restore", "123", "--name", "Copy"], /--name goes with --as-new/],
    [["restore", "123", "--as-new", "--name"], /--name requires a value/],
    [["restore", "123", "--as-new", "--name", "  "], /--name must not be empty/],
    [["restore", "favourites", "--as-new"], /--as-new applies to a playlist/],
    [["restore", "123", "--force"], /Unknown argument: --force/],
    [["list", "123", "--apply"], /Unknown argument: --apply/],
    [["diff", "123", "--as-new"], /Unknown argument: --as-new/],
    [["frobnicate"], /Unknown snapshots action/],
  ])("parseSnapshotsArgs(%j) throws", (argv, message) => {
    expect(() => parseSnapshotsArgs(argv)).toThrow(message);
  });
});

describe("parseSuggestSongsArgs", () => {
  it("parses the defaults", () =>
    expect(parseSuggestSongsArgs(["123"])).toMatchObject({ count: 25, cap: 100, apply: false, ignoreNever: false }));
  it("parses all the flags", () =>
    expect(parseSuggestSongsArgs(["123", "--count", "40", "--from-songs", "all", "--apply", "--ignore-never"])).toMatchObject({
      count: 40,
      cap: "all",
      apply: true,
      ignoreNever: true,
    }));
  it("reads --from, and leaves it absent without", () => {
    expect(parseSuggestSongsArgs(["123", "--from", "listenbrainz"]).from).toBe("listenbrainz");
    expect(parseSuggestSongsArgs(["123"]).from).toBeUndefined();
    expect(() => parseSuggestSongsArgs(["123", "--from", "spotify"])).toThrow("--from needs one of: lastfm, listenbrainz");
  });
  it("reads a numeric cap as a number", () => expect(parseSuggestSongsArgs(["123", "--from-songs", "250"]).cap).toBe(250));
  it.each([["--count", "0"], ["--count", "101"], ["--from-songs", "75"]])("refuses %s %s", (flag, value) =>
    expect(() => parseSuggestSongsArgs(["123", flag, value])).toThrow());
  it("needs a playlist", () => expect(() => parseSuggestSongsArgs([])).toThrow(/playlist/));
  it("refuses an unknown flag and a second playlist", () => {
    expect(() => parseSuggestSongsArgs(["123", "--bogus"])).toThrow(/Unknown/);
    expect(() => parseSuggestSongsArgs(["123", "456"])).toThrow(/Unknown/);
  });
});

describe("parseCompareArgs", () => {
  it("takes two playlists, with defaults", () => {
    expect(parseCompareArgs(["12", "34"])).toEqual({
      a: { type: "playlist", playlistId: qid(12) },
      b: { type: "playlist", playlistId: qid(34) },
      includeCredits: false,
      apply: false,
    });
  });

  it("takes favourites for either side", () => {
    expect(parseCompareArgs(["favourites", "12"]).a).toEqual({ type: "favourites" });
    expect(parseCompareArgs(["12", "favorites"]).b).toEqual({ type: "favourites" });
  });

  it("takes the options and the actions", () => {
    expect(
      parseCompareArgs(["12", "34", "--include-credits", "--remove-extra-artists", "b", "--copy-missing-to", "a", "--apply"]),
    ).toMatchObject({ includeCredits: true, removeExtraArtists: "b", copyMissingTo: "a", apply: true });
  });

  it("refuses a side that is neither a or b", () => {
    expect(() => parseCompareArgs(["12", "34", "--remove-extra-artists", "c"])).toThrow(/a or b/);
    expect(() => parseCompareArgs(["12", "34", "--copy-missing-to"])).toThrow(/a or b/);
  });

  it("needs exactly two sides", () => {
    expect(() => parseCompareArgs(["12"])).toThrow(/two/);
    expect(() => parseCompareArgs(["12", "34", "56"])).toThrow(/two/);
    expect(() => parseCompareArgs(["12", "nonsense"])).toThrow(/nonsense/);
  });

  it("refuses the same playlist twice", () => {
    expect(() => parseCompareArgs(["12", "12"])).toThrow(/same playlist/);
  });

  it("refuses an unknown argument", () => {
    expect(() => parseCompareArgs(["12", "34", "--shuffle"])).toThrow("Unknown argument: --shuffle");
  });
});

describe("parseSettingsArgs: cache", () => {
  it("shows, sets times, playlists, the size, resets and clears", () => {
    expect(parseSettingsArgs(["cache"])).toEqual({ action: "cache-show" });
    expect(parseSettingsArgs(["cache", "track", "7"])).toEqual({ action: "cache-set", change: { days: { track: 7 } } });
    expect(parseSettingsArgs(["cache", "playlists", "off"])).toEqual({ action: "cache-set", change: { playlists: false } });
    expect(parseSettingsArgs(["cache", "size", "500"])).toEqual({ action: "cache-set", change: { maxMegabytes: 500 } });
    expect(parseSettingsArgs(["cache", "reset"])).toEqual({ action: "cache-reset" });
    expect(parseSettingsArgs(["cache", "clear"])).toEqual({ action: "cache-clear" });
    expect(parseSettingsArgs(["cache", "clear", "playlists"])).toEqual({ action: "cache-clear", kind: "playlists" });
  });

  it("refuses an unknown kind or a value that is not a number", () => {
    expect(() => parseSettingsArgs(["cache", "nope", "7"])).toThrow(/^Unknown cache kind: nope \(one of track, isrc/);
    expect(() => parseSettingsArgs(["cache", "track", "week"])).toThrow("settings cache track needs a whole number of days");
    expect(() => parseSettingsArgs(["cache", "clear", "nope"])).toThrow(/Unknown cache kind: nope/);
    expect(() => parseSettingsArgs(["cache", "playlists", "maybe"])).toThrow("settings cache playlists needs on or off");
  });
});

describe("parseSettingsArgs: preferences", () => {
  it("shows, sets by kebab-case name, and resets", () => {
    expect(parseSettingsArgs(["preferences"])).toEqual({ action: "preferences-show" });
    expect(parseSettingsArgs(["preferences", "reset"])).toEqual({ action: "preferences-reset", yes: false });
    expect(parseSettingsArgs(["kept", "reset"])).toEqual({ action: "preferences-reset", group: "kept", yes: false });
    expect(parseSettingsArgs(["kept", "reset", "--yes"])).toEqual({ action: "preferences-reset", group: "kept", yes: true });
    expect(parseSettingsArgs(["ui", "port", "4567"])).toEqual({ action: "preferences-set", change: { ui: { port: 4567 } }, yes: false });
    expect(parseSettingsArgs(["ui", "open-browser", "off"])).toEqual({ action: "preferences-set", change: { ui: { openBrowser: false } }, yes: false });
    expect(parseSettingsArgs(["kept", "snapshot-daily-days", "30", "--yes"])).toEqual({
      action: "preferences-set",
      change: { kept: { snapshotDailyDays: 30 } },
      yes: true,
    });
    expect(parseSettingsArgs(["schedule", "job-at", "07:30"])).toEqual({ action: "preferences-set", change: { schedule: { jobAt: "07:30" } }, yes: false });
    expect(parseSettingsArgs(["advanced", "upgrade-ceiling", "24/96"])).toEqual({
      action: "preferences-set",
      change: { advanced: { upgradeCeiling: "24/96" } },
      yes: false,
    });
  });

  it("refuses an unknown setting, a missing or unusable value, and stray words", () => {
    expect(() => parseSettingsArgs(["kept", "nope", "3"])).toThrow(/^Unknown setting: kept nope \(one of snapshot-all-days, /);
    expect(() => parseSettingsArgs(["kept", "snapshot-daily-days"])).toThrow("settings kept snapshot-daily-days needs a value");
    expect(() => parseSettingsArgs(["kept", "snapshot-daily-days", "many"])).toThrow("settings kept snapshot-daily-days needs a whole number");
    expect(() => parseSettingsArgs(["ui", "open-browser", "maybe"])).toThrow("settings ui open-browser needs on or off");
    expect(() => parseSettingsArgs(["ui", "port", "1", "2"])).toThrow("Unknown argument: 2");
    expect(() => parseSettingsArgs(["ui", "port", "1", "--no"])).toThrow("Unknown argument: --no");
    expect(() => parseSettingsArgs(["preferences", "kept"])).toThrow("Unknown argument: kept");
  });
});

describe("saved tool defaults in the parsers", () => {
  const saved = {
    ...NO_DEFAULTS,
    tracksPerArtist: 4,
    suggestCount: 40,
    suggestSeeds: 250 as const,
    newReleasesDays: 14,
    newReleasesInclude: ["album", "live"] as ("album" | "live")[],
    discoveryArtists: 20,
    discoveryTracksPerArtist: 6,
  };
  it("playlist-from-artists takes the saved count without --tracks, and --tracks wins", () => {
    expect(parsePlaylistArgs(["--name", "x", "A"], saved).tracksPerArtist).toBe(4);
    expect(parsePlaylistArgs(["--name", "x", "A", "--tracks", "7"], saved).tracksPerArtist).toBe(7);
    expect(parsePlaylistArgs(["--name", "x", "A"]).tracksPerArtist).toBeUndefined();
  });
  it("suggest-songs takes the saved count and seeds, and each flag wins", () => {
    expect(parseSuggestSongsArgs(["123"], saved)).toMatchObject({ count: 40, cap: 250 });
    expect(parseSuggestSongsArgs(["123", "--count", "10", "--from-songs", "all"], saved)).toMatchObject({ count: 10, cap: "all" });
    expect(parseSuggestSongsArgs(["123"])).toMatchObject({ count: 25, cap: 100 });
  });
  it("new-releases takes the saved window and kinds, and --days, --since and --include win", () => {
    expect(parseNewReleasesArgs([], saved)).toMatchObject({ days: 14, include: ["album", "live"] });
    expect(parseNewReleasesArgs(["--days", "3", "--include", "eps"], saved)).toMatchObject({ days: 3, include: ["ep-single"] });
    const since = parseNewReleasesArgs(["--since", "2026-01-01"], saved);
    expect(since.since).toBe("2026-01-01");
    expect(since.days).toBeUndefined();
    expect(parseNewReleasesArgs([]).days).toBeUndefined();
  });
  it("a new discovery job takes the saved sizes; a flag wins; other jobs are unchanged", () => {
    const source = (args: string[], defaults = saved) => (parseJobsArgs(["create", ...args, "--name", "Radio"], defaults) as { definition: { source: Record<string, unknown> } }).definition.source;
    expect(source(["discovery", "Air"])).toMatchObject({ artistsPerRotation: 20, tracksPerArtist: 6 });
    expect(source(["discovery", "Air", "--artists-per-rotation", "8", "--tracks-per-artist", "2"])).toMatchObject({ artistsPerRotation: 8, tracksPerArtist: 2 });
    expect(source(["discovery", "Air"], NO_DEFAULTS)).not.toHaveProperty("artistsPerRotation");
    expect(source(["new-releases", "Air"])).not.toHaveProperty("artistsPerRotation");
  });
});

describe("jobs create with saved schedule defaults", () => {
  const argv = ["create", "new-releases", "--favourites", "--name", "Fresh"];
  it("uses the saved time, and the saved weekday for a weekly job", () => {
    expect(parseJobsArgs([...argv, "--every", "week"], undefined, { at: "21:00", weekday: 5 })).toMatchObject({
      definition: { schedule: { every: "week", weekday: 5, at: "21:00" } },
    });
    expect(parseJobsArgs(argv, undefined, { at: "21:00", weekday: 5 })).toMatchObject({ definition: { schedule: { every: "day", at: "21:00" } } });
  });
  it("lets a flag win, and uses 06:00 Monday without defaults", () => {
    expect(parseJobsArgs([...argv, "--at", "07:30"], undefined, { at: "21:00", weekday: 5 })).toMatchObject({ definition: { schedule: { at: "07:30" } } });
    expect(parseJobsArgs([...argv, "--every", "week"])).toMatchObject({ definition: { schedule: { every: "week", weekday: 1, at: "06:00" } } });
  });
});
