import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { IMPORT_FORMATS, parseCollection, type ParsedTrack } from "../features/import-export.js";
import { IMPORT_FORMAT_LABELS, openForeign } from "../features/import-formats.js";
import { MAX_BODY_BYTES } from "../server/http.js";
import {
  SHOWN_LIMIT,
  UPLOAD_LIMIT,
  afterEdit,
  asCollectionJson,
  chosenFormat,
  formatOptions,
  largeFileNote,
  listOptions,
  readingLine,
  recognisedLine,
  recognition,
  requestFor,
  tooLarge,
} from "./import-view.js";

describe("formatOptions", () => {
  it("starts with Detect from file, then every import format with its label", () => {
    const options = formatOptions();
    expect(options[0]).toEqual({ value: "auto", label: "Detect from file" });
    expect(options.slice(1).map((o) => o.value)).toEqual([...IMPORT_FORMATS]);
    for (const option of options.slice(1)) {
      expect(option.label).toBe(IMPORT_FORMAT_LABELS[option.value as keyof typeof IMPORT_FORMAT_LABELS]);
    }
  });
});

describe("chosenFormat", () => {
  const SHAZAM = "Shazam Library,,\nTitle,Artist\nA,B\n";
  it("takes the select's value when it is a format", () => {
    expect(chosenFormat("json", SHAZAM, "x.csv")).toBe("json");
  });
  it("on auto goes by content, then extension", () => {
    expect(chosenFormat("auto", SHAZAM, "x.txt")).toBe("shazam");
    expect(chosenFormat("auto", "a - b", "x.txt")).toBe("text");
    expect(chosenFormat("auto", "a - b", "x.dat")).toBeUndefined();
    expect(chosenFormat("auto", "a - b", undefined)).toBeUndefined();
  });
});

describe("listOptions", () => {
  it("is empty for a file that is one list", () => {
    expect(listOptions([{ name: "(unnamed)", count: 4 }], 4, "shazam", false)).toEqual([]);
    expect(listOptions([{ name: "Road trip", count: 3 }], 3, "apple-xml", false)).toEqual([]);
    expect(listOptions([], 0, "apple-xml", false)).toEqual([]);
  });
  it("offers what all reads first, then each list with its count", () => {
    expect(
      listOptions(
        [
          { name: "Road", count: 3 },
          { name: "Run", count: 4 },
        ],
        6,
        "tunemymusic",
        false,
      ),
    ).toEqual([
      { value: "", label: "All of them (6 songs)" },
      { value: "Road", label: "Road (3)" },
      { value: "Run", label: "Run (4)" },
    ]);
  });
});

describe("tooLarge", () => {
  it("is undefined within the limit, and a message beyond it", () => {
    expect(tooLarge(1000, 1000)).toBeUndefined();
    expect(tooLarge(3 * 1024 * 1024, 2 * 1024 * 1024)).toBe(
      "This file is 3.0 MB; the most that can be sent is 2.0 MB.",
    );
    expect(tooLarge(1500, 1000)).toBe("This file is 1.5 kB; the most that can be sent is 1000 B.");
  });
  it("says what would be sent when the request was measured rather than the file", () => {
    expect(tooLarge(1500, 1000, "request")).toBe("This would send 1.5 kB; the most that can be sent is 1000 B.");
    expect(tooLarge(1500, 1000, "file")).toBe("This file is 1.5 kB; the most that can be sent is 1000 B.");
    expect(tooLarge(1000, 1000, "request")).toBeUndefined();
  });
  it("uses the server's request limit", () => {
    expect(UPLOAD_LIMIT).toBeLessThanOrEqual(MAX_BODY_BYTES);
    expect(UPLOAD_LIMIT).toBeGreaterThan(MAX_BODY_BYTES * 0.9);
  });
});

describe("largeFileNote", () => {
  it("names the file and its size", () => {
    expect(largeFileNote("Library.xml", 3 * 1024 * 1024)).toBe(
      "Library.xml, 3.0 MB: too large to show here; it will be read as chosen below.",
    );
  });
});

describe("recognisedLine", () => {
  it("says what the file was recognised as", () => {
    expect(recognisedLine("shazam")).toBe("Recognised as Shazam library (CSV).");
    expect(recognisedLine("text")).toBe("Read as Plain text.");
  });
});

describe("asCollectionJson", () => {
  it("round-trips through parseCollection to the same songs, accented names intact", () => {
    const songs: ParsedTrack[] = [
      { title: "Café del Mar", artist: "Énergie", album: "Été", isrc: "FR1234567890" },
      { title: "Only title" },
      { title: "Quote \" and, comma", artist: "A\nB" },
    ];
    const back = parseCollection(asCollectionJson(songs), "json", "tracks");
    expect(back).toEqual({ kind: "tracks", items: songs });
  });
});

describe("index.html", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const select = (id: string): string => {
    const match = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html);
    expect(match, id).not.toBeNull();
    return match![1]!;
  };
  it("leaves the format select empty; the page fills it from formatOptions", () => {
    expect(select("ie-import-format")).not.toContain("<option");
  });
  it("has a hidden Which list field with an empty select", () => {
    expect(/id="ie-import-list-field"[^>]*hidden/.test(html)).toBe(true);
    expect(select("ie-import-list")).not.toContain("<option");
  });
});

// --- Fix wave ----------------------------------------------------------------

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n';
const song = (id: number): string =>
  `<key>${id}</key><dict><key>Track ID</key><integer>${id}</integer>` +
  `<key>Name</key><string>Song ${id}</string><key>Artist</key><string>Artist ${id}</string></dict>`;
const lib = (tracks: number, playlists: string): string =>
  `${XML_HEAD}<key>Tracks</key><dict>${Array.from({ length: tracks }, (_, i) => song(i + 1)).join("")}</dict>` +
  `<key>Playlists</key><array>${playlists}</array></dict></plist>`;
const pl = (name: string, ids: number[], flags = ""): string =>
  `<dict><key>Name</key><string>${name}</string>${flags}<key>Playlist Items</key><array>` +
  ids.map((id) => `<dict><key>Track ID</key><integer>${id}</integer></dict>`).join("") +
  "</array></dict>";
const MASTER = "<key>Master</key><true/>";
/** A library of 4 songs with playlists of 2 and 1. */
const LIBRARY = lib(4, pl("Library", [1, 2, 3, 4], MASTER) + pl("Two", [1, 2]) + pl("One", [3]));
const TMM =
  "Playlist name,Type,Track name,Artist name,ISRC\n" +
  "Road trip,Playlist,Halo,Beyoncé,X1\n" +
  ",Favorite,Jóga,Björk,\n" +
  ",Favorite,Hyperballad,Björk,\n" +
  "Chill,Playlist,Halo,Beyoncé,X1\n";

const optionsOf = (content: string, format: "apple-xml" | "tunemymusic") => {
  const opened = openForeign(content, format);
  return listOptions(opened.lists, opened.all, format, opened.library);
};

describe("listOptions for each shape of file", () => {
  it("a library of 4 songs with playlists of 2 and 1 offers the whole library first", () => {
    expect(optionsOf(LIBRARY, "apple-xml")).toEqual([
      { value: "", label: "The whole library (4 songs)" },
      { value: "Two", label: "Two (2)" },
      { value: "One", label: "One (1)" },
    ]);
  });
  it("a library with one user playlist is offered, with two options", () => {
    expect(optionsOf(lib(4, pl("Library", [1, 2, 3, 4], MASTER) + pl("Faves", [3])), "apple-xml")).toEqual([
      { value: "", label: "The whole library (4 songs)" },
      { value: "Faves", label: "Faves (1)" },
    ]);
  });
  it("a one-playlist export offers none", () => {
    expect(optionsOf(lib(3, pl("Road trip", [3, 1, 2])), "apple-xml")).toEqual([]);
  });
  it("a file of lists without a library says All of them, counting a song in two lists once", () => {
    expect(optionsOf(lib(4, pl("A", [1, 2]) + pl("B", [3])), "apple-xml")[0]).toEqual({
      value: "",
      label: "All of them (4 songs)",
    });
    expect(optionsOf(TMM, "tunemymusic")).toEqual([
      { value: "", label: "All of them (3 songs)" },
      { value: "Road trip", label: "Road trip (1)" },
      { value: "Favorite", label: "Favorite (2)" },
      { value: "Chill", label: "Chill (1)" },
    ]);
  });
  it("no list shares the value of all of them", () => {
    const options = optionsOf(TMM.replace(",Favorite,", ",,").replace(",Favorite,", ",,"), "tunemymusic");
    expect(options.slice(1).map((o) => o.value)).toEqual(["Road trip", "(unnamed)", "Chill"]);
    expect(options.filter((o) => o.value === "")).toHaveLength(1);
  });
});

describe("requestFor", () => {
  const opener = (content: string, format: "apple-xml" | "tunemymusic" | "shazam") => vi.fn(() => openForeign(content, format));

  it("refuses a library XML for favourite albums or artists, before reading it", () => {
    for (const kind of ["albums", "artists"] as const) {
      const open = opener(LIBRARY, "apple-xml");
      expect(requestFor({ format: "apple-xml", kind, content: LIBRARY, list: "", open })).toEqual({
        error: "An Apple Music / iTunes library (XML) export holds tracks; import it into favourite tracks or a playlist",
      });
      expect(open).not.toHaveBeenCalled();
    }
  });

  it("sends a library XML for favourite tracks as the songs, all of them or the chosen list's", () => {
    const all = requestFor({ format: "apple-xml", kind: "tracks", content: LIBRARY, list: "", open: opener(LIBRARY, "apple-xml") });
    if (!("request" in all)) throw new Error(all.error);
    expect(all.request.format).toBe("json");
    expect(all.request.kind).toBe("tracks");
    expect(all.request.list).toBeUndefined();
    expect(parseCollection(all.request.content, "json", "tracks").items).toHaveLength(4);
    const two = requestFor({ format: "apple-xml", kind: "tracks", content: LIBRARY, list: "Two", open: opener(LIBRARY, "apple-xml") });
    if (!("request" in two)) throw new Error(two.error);
    expect(parseCollection(two.request.content, "json", "tracks").items.map((t) => "title" in t && t.title)).toEqual([
      "Song 1",
      "Song 2",
    ]);
  });

  it("refuses any file of another tool for albums or artists, and passes the others through", () => {
    expect(requestFor({ format: "shazam", kind: "albums", content: "x", list: "", open: opener("", "shazam") })).toEqual({
      error: "A Shazam library (CSV) export holds tracks; import it into favourite tracks or a playlist",
    });
    expect(requestFor({ format: "csv", kind: "albums", content: "title,artist,id\n", list: "", open: opener("", "shazam") })).toEqual({
      request: { format: "csv", content: "title,artist,id\n", kind: "albums" },
    });
    expect(requestFor({ format: "tunemymusic", kind: "tracks", content: TMM, list: "Favorite", open: opener(TMM, "tunemymusic") })).toEqual({
      request: { format: "tunemymusic", content: TMM, kind: "tracks", list: "Favorite" },
    });
    expect(requestFor({ format: "tunemymusic", kind: "tracks", content: TMM, list: "", open: opener(TMM, "tunemymusic") })).toEqual({
      request: { format: "tunemymusic", content: TMM, kind: "tracks" },
    });
  });

  it("says what is wrong when the library cannot give the songs", () => {
    expect(requestFor({ format: "apple-xml", kind: "tracks", content: LIBRARY, list: "Gym", open: opener(LIBRARY, "apple-xml") })).toEqual({
      error: 'No list called "Gym" in this file; it has: Two, One.',
    });
  });

  it("measures the request as sent, after JSON encoding, for every format", () => {
    const quotes = '"'.repeat(40);
    const result = requestFor({ format: "text", kind: "tracks", content: quotes, list: "", open: opener("", "shazam"), limit: 60 });
    // 40 bytes of file, more than 60 once each quote is escaped: what would be sent is too much.
    expect(result).toEqual({ error: expect.stringMatching(/^This would send \d+ B; the most that can be sent is 60 B\.$/) });
    // A file too large as it is says so.
    expect(requestFor({ format: "text", kind: "tracks", content: "a - b\n".repeat(20), list: "", open: opener("", "shazam"), limit: 60 })).toEqual({
      error: "This file is 120 B; the most that can be sent is 60 B.",
    });
    expect(requestFor({ format: "text", kind: "tracks", content: "a - b", list: "", open: opener("", "shazam"), limit: 60 })).toEqual({
      request: { format: "text", content: "a - b", kind: "tracks" },
    });
  });

  it("asks for one list when a reduced library is still too large", () => {
    const result = requestFor({ format: "apple-xml", kind: "tracks", content: LIBRARY, list: "", open: opener(LIBRARY, "apple-xml"), limit: 100 });
    expect(result).toEqual({ error: expect.stringMatching(/^This would send \d+ B; the most that can be sent is 100 B\. Choose one list\.$/) });
    const bare = lib(4, "");
    expect(requestFor({ format: "apple-xml", kind: "tracks", content: bare, list: "", open: opener(bare, "apple-xml"), limit: 100 })).toEqual({
      error: expect.stringMatching(/^This would send \d+ B; the most that can be sent is 100 B\.$/),
    });
  });
});

describe("recognition", () => {
  const SHAZAM = "Shazam Library\nTitle,Artist\nHalo,Beyoncé\n";
  it("says what a chosen file is read as when detecting", () => {
    expect(recognition("auto", "Queen - Don't Stop Me Now\n", "songs.txt")).toEqual({
      format: "text",
      line: { text: "Read as Plain text.", error: false },
    });
    expect(recognition("auto", SHAZAM, "x.dat")).toEqual({
      format: "shazam",
      line: { text: "Recognised as Shazam library (CSV).", error: false },
    });
    expect(recognition("auto", "a - b", "x.dat")).toEqual({
      format: undefined,
      line: { text: "Choose a format, or a file with a known extension.", error: true },
    });
  });
  it("says nothing for pasted text being detected, or a format chosen and read as chosen", () => {
    expect(recognition("auto", SHAZAM, undefined)).toEqual({ format: "shazam", line: undefined });
    expect(recognition("json", "{}", "x.json")).toEqual({ format: "json", line: undefined });
    expect(recognition("auto", "  ", "x.txt")).toEqual({
      format: undefined,
      line: { text: "Choose a format, or a file with a known extension.", error: true },
    });
  });
  it("says so when an explicit CSV or text is read as a tool's format", () => {
    expect(recognition("csv", SHAZAM, undefined)).toEqual({
      format: "shazam",
      line: { text: "Read as Shazam library (CSV): the file has that tool's columns.", error: false },
    });
    expect(chosenFormat("csv", SHAZAM, undefined)).toBe("shazam");
  });
});

describe("afterEdit", () => {
  it("keeps the chosen file's name and drops what was held aside", () => {
    expect(afterEdit("Queen - Don't Stop Me Now (edited)", "songs.txt")).toEqual({
      fileName: "songs.txt",
      large: undefined,
      note: undefined,
    });
    expect(recognition("auto", "Queen - Don't Stop Me Now (edited)", afterEdit("x", "songs.txt").fileName).format).toBe("text");
  });
  it("holds a paste of more than SHOWN_LIMIT aside, with a note for the box", () => {
    const big = "a - b\n".repeat(Math.ceil(SHOWN_LIMIT / 6) + 1);
    expect(afterEdit(big, undefined)).toEqual({
      fileName: undefined,
      large: big,
      note: largeFileNote("Pasted text", new TextEncoder().encode(big).length),
    });
  });
});

describe("readingLine", () => {
  it("names the file being read", () => {
    expect(readingLine("Library.xml")).toBe("Reading Library.xml...");
  });
});
