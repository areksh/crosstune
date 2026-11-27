import { describe, expect, it } from "vitest";
import {
  IMPORT_FORMAT_LABELS,
  chooseImportFormat,
  describeRead,
  openForeign,
  readForCommandLine,
  MAX_XML_DEPTH,
  decodeImportBytes,
  foreignKindRefusal,
  hasListChoice,
  listsIn,
  parseForeign,
  recogniseImport,
} from "./import-formats.js";
import {
  IMPORT_FORMATS,
  effectiveImportFormat,
  parseCollection,
  serializeCollection,
  type Collection,
} from "./import-export.js";
import { tagId, type AlbumId, type ArtistId, type TrackId } from "../services/ids.js";

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
const utf16 = (text: string, order: "le" | "be", mark: boolean): Uint8Array => {
  const out: number[] = mark ? (order === "le" ? [0xff, 0xfe] : [0xfe, 0xff]) : [];
  for (const unit of text) {
    const code = unit.codePointAt(0)!;
    if (code > 0xffff) throw new Error("test helper: BMP only");
    out.push(...(order === "le" ? [code & 255, code >> 8] : [code >> 8, code & 255]));
  }
  return Uint8Array.from(out);
};

const EXPORTIFY_NEW =
  '"Track URI","Track Name","Artist URI(s)","Artist Name(s)","Album URI","Album Name",' +
  '"Album Release Date","Disc Number","Track Number","Track Duration (ms)","Explicit",' +
  '"Popularity","ISRC","Added By","Added At"\n';
const EXPORTIFY_OLD =
  "Spotify ID,Popularity,Artist Name,Track Name,Album Name,Duration (ms),Genres\r\n";

// --- Files ------------------------------------------------------------------

function track(id: number, name: string, artist: string, album: string, extra = ""): string {
  return (
    `<key>${id}</key><dict><key>Track ID</key><integer>${id}</integer>` +
    `<key>Name</key><string>${name}</string><key>Artist</key><string>${artist}</string>` +
    `<key>Album</key><string>${album}</string>${extra}</dict>`
  );
}

const XML_HEAD =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
  '<plist version="1.0">\n<dict>\n<key>Major Version</key><integer>1</integer>\n';

const ONE_PLAYLIST = `${XML_HEAD}<key>Tracks</key><dict>
${track(10, "Halo", "Beyoncé", "I Am... Sasha Fierce")}
${track(11, "Glósóli", "Sigur Rós", "Takk...")}
${track(12, "Merry Christmas, Mr. Lawrence", "坂本龍一", "Merry Christmas, Mr. Lawrence")}
</dict>
<key>Playlists</key><array><dict><key>Name</key><string>Road trip</string>
<key>Playlist Items</key><array>
<dict><key>Track ID</key><integer>12</integer></dict>
<dict><key>Track ID</key><integer>10</integer></dict>
<dict><key>Track ID</key><integer>11</integer></dict>
</array></dict></array></dict></plist>`;

const LIBRARY = `${XML_HEAD}<key>Tracks</key><dict>
${track(1, "Dancing Queen &amp; Co", "ABBA", "Arrival")}
${track(2, "Caf&#233; del Mar", "Energy 52", "Singles")}
${track(3, "Halo", "Beyoncé", "I Am... Sasha Fierce")}
${track(4, "Episode 12", "Some Show", "Podcasts", "<key>Podcast</key><true/>")}
${track(5, "Some Film", "Studio", "Films", "<key>Movie</key><true/><key>Has Video</key><true/>")}
${track(6, "S01E01", "Network", "Show", "<key>TV Show</key><true/>")}
${track(7, "New Recording 3", "Me", "Memos", "<key>Genre</key><string>Voice Memo</string>")}
${track(8, "Chapter One", "Reader", "A Book", "<key>Audiobook</key><true/>")}
${track(9, "Glósóli", "Sigur Rós", "Takk...")}
</dict>
<key>Playlists</key><array>
<dict><key>Name</key><string>Library</string><key>Master</key><true/><key>Playlist Items</key><array>
<dict><key>Track ID</key><integer>1</integer></dict></array></dict>
<dict><key>Name</key><string>Music</string><key>Distinguished Kind</key><integer>4</integer>
<key>Playlist Items</key><array><dict><key>Track ID</key><integer>1</integer></dict></array></dict>
<dict><key>Name</key><string>Folder of lists</string><key>Folder</key><true/></dict>
<dict><key>Name</key><string>Morning</string><key>Playlist Items</key><array>
<dict><key>Track ID</key><integer>3</integer></dict>
<dict><key>Track ID</key><integer>4</integer></dict>
<dict><key>Track ID</key><integer>1</integer></dict></array></dict>
<dict><key>Name</key><string>Evening</string><key>Playlist Items</key><array>
<dict><key>Track ID</key><integer>9</integer></dict></array></dict>
</array></dict></plist>`;

const APPLE_TEXT =
  "Name\tArtist\tComposer\tAlbum\tGrouping\tGenre\tSize\tTime\n" +
  'Halo\tBeyoncé\t\tI Am... Sasha Fierce\t\tPop\t100\t3:21\n' +
  'He said "hi", then left\tSigur Rós\t\tTakk...\t\tRock\t100\t4:01\n' +
  "Merry Christmas\t坂本龍一\t\tMerry Christmas\t\tScore\t100\t5:00\n";

const SHAZAM =
  "Shazam Library\n" +
  "Index,TagTime,Title,Artist,URL,TrackKey\n" +
  '1,2024-01-02,Halo,Beyoncé,https://shz.am/a,111\n' +
  '2,2024-01-03,"Glósóli, live",Sigur Rós,https://shz.am/b,222\n' +
  '3,2024-02-01,Halo,Beyoncé,https://shz.am/a,111\n' +
  '4,2024-02-02,Merry Christmas,坂本龍一,https://shz.am/c,333\n';

const TUNEMYMUSIC =
  "Playlist name,Type,Track name,Artist name,Album,Playlist owner,ISRC\n" +
  'Road trip,Playlist,Halo,Beyoncé,I Am... Sasha Fierce,me,USSM10802700\n' +
  'Road trip,Playlist,"Glósóli, live",Sigur Rós,Takk...,me,\n' +
  "Calm,Playlist,Merry Christmas,坂本龍一,Merry Christmas,me,JPPC09000001\n" +
  "Calm,Playlist,Halo,Beyoncé,I Am... Sasha Fierce,me,USSM10802700\n";

const SOUNDIIZ =
  "title,artist,album,isrc,platform,trackId,duration,addedDate,addedBy,url\n" +
  'Stay,"Sam Smith, Kim Petras",Unholy,GBUM72205000,spotify,abc,200,2024-01-01,me,u\n' +
  '"September (Remix ""2024"")","Earth, Wind & Fire","Greatest, Hits",USSM17800001,tidal,1,215,2024-01-01,me,u\n' +
  '"Line\nBreak",Sigur Rós,Takk...,,spotify,2,300,2024-01-01,me,u\n' +
  "Merry Christmas,坂本龍一,Merry Christmas,,qobuz,3,300,2024-01-01,me,u\n";

// --- Tests ------------------------------------------------------------------

describe("decodeImportBytes", () => {
  it("reads UTF-8 with and without a mark, UTF-16 of either order with a mark, and UTF-16 without one by its zero bytes", () => {
    const text = "title,artist\nHalo,Beyoncé\n";
    const utf8 = new TextEncoder().encode(text);
    expect(decodeImportBytes(utf8)).toBe(text);
    expect(decodeImportBytes(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8]))).toBe(text);
    expect(decodeImportBytes(utf16(text, "le", true))).toBe(text);
    expect(decodeImportBytes(utf16(text, "be", true))).toBe(text);
    expect(decodeImportBytes(utf16(text, "le", false))).toBe(text);
    expect(decodeImportBytes(utf16(text, "be", false))).toBe(text);
    expect(decodeImportBytes(new Uint8Array())).toBe("");
  });

  it("reads the old Mac encoding when the bytes are not valid UTF-8", () => {
    // "Beyoncé" with é as the MacRoman byte 0x8E, which is not valid UTF-8.
    const mac = bytes(0x42, 0x65, 0x79, 0x6f, 0x6e, 0x63, 0x8e);
    expect(decodeImportBytes(mac)).toBe("Beyoncé");
  });

  it("does not garble a valid UTF-8 file that has accents", () => {
    const text = "Sigur Rós, Beyoncé, 坂本龍一";
    expect(decodeImportBytes(new TextEncoder().encode(text))).toBe(text);
  });
});

describe("recogniseImport", () => {
  it("knows each new format from its content", () => {
    expect(recogniseImport(ONE_PLAYLIST)).toBe("apple-xml");
    expect(recogniseImport(LIBRARY)).toBe("apple-xml");
    expect(recogniseImport(`﻿  \n${LIBRARY}`)).toBe("apple-xml");
    expect(recogniseImport(APPLE_TEXT)).toBe("apple-text");
    expect(recogniseImport(APPLE_TEXT.replace(/\n/g, "\r"))).toBe("apple-text");
    expect(recogniseImport(SHAZAM)).toBe("shazam");
    expect(recogniseImport(SHAZAM.toUpperCase())).toBe("shazam");
    expect(recogniseImport(TUNEMYMUSIC)).toBe("tunemymusic");
    expect(recogniseImport(SOUNDIIZ)).toBe("soundiiz");
    expect(recogniseImport(SOUNDIIZ.replace(/,/g, ";").split("\n")[0]! + "\n")).toBe("soundiiz");
  });

  it("still knows an Exportify file as spotify, and a TuneMyMusic file as tunemymusic", () => {
    expect(recogniseImport(EXPORTIFY_NEW)).toBe("spotify");
    expect(recogniseImport(EXPORTIFY_OLD)).toBe("spotify");
    expect(recogniseImport(TUNEMYMUSIC)).toBe("tunemymusic");
    expect(recogniseImport("Track name,Artist name,Album,ISRC,Type\nHalo,Beyoncé,,,Playlist\n")).toBe(
      "tunemymusic",
    );
  });

  it("says nothing for crosstune's own csv, json, text and m3u, and for an XML that is not a library", () => {
    const own: Collection = {
      kind: "tracks",
      items: [{ id: tagId<TrackId>("qobuz", 1), title: "Halo", artist: "Beyoncé", album: "A", isrc: "X" }],
    };
    for (const format of ["csv", "json", "text", "m3u"] as const) {
      expect(recogniseImport(serializeCollection(own, format))).toBeUndefined();
    }
    expect(recogniseImport('<?xml version="1.0"?><plist><dict><key>Other</key><string/></dict></plist>')).toBeUndefined();
    expect(recogniseImport("<html><body>Tracks</body></html>")).toBeUndefined();
    expect(recogniseImport("")).toBeUndefined();
  });
});

describe("recogniseImport, more", () => {
  const APPLE_AS_CSV =
    "Name,Artist,Composer,Album,Grouping,Genre,Size,Time\n" +
    'Halo,Beyoncé,,I Am... Sasha Fierce,,Pop,100,3:21\n' +
    '"He said ""hi"", then left",Sigur Rós,,Takk...,,Rock,100,4:01\n';

  it("knows an Apple Music text export re-saved as a comma or semicolon CSV, and reads it with the CSV reader", () => {
    expect(recogniseImport(APPLE_AS_CSV)).toBe("apple-text");
    const semicolons = "Name;Artist;Album;Track Number;Kind\nHalo;Beyoncé;I Am...;1;AAC audio file\n";
    expect(recogniseImport(semicolons)).toBe("apple-text");
    expect(recogniseImport("name,artist,date added\nHalo,Beyoncé,2024\n")).toBe("apple-text");
    expect(parseForeign(APPLE_AS_CSV, "apple-text")).toEqual([
      { title: "Halo", artist: "Beyoncé", album: "I Am... Sasha Fierce" },
      { title: 'He said "hi", then left', artist: "Sigur Rós", album: "Takk..." },
    ]);
    expect(parseForeign(semicolons, "apple-text")).toEqual([{ title: "Halo", artist: "Beyoncé", album: "I Am..." }]);
    expect(parseForeign(APPLE_TEXT, "apple-text")).toHaveLength(3);
  });

  it("leaves crosstune's own csv and a bare name,artist header alone, and lets the other tools' headers win", () => {
    const own = (kind: "tracks" | "albums" | "artists"): Collection =>
      kind === "tracks"
        ? { kind, items: [{ id: tagId<TrackId>("qobuz", 1), title: "Halo", artist: "Beyoncé", album: "A", isrc: "X" }] }
        : kind === "albums"
          ? { kind, items: [{ id: tagId<AlbumId>("qobuz", "a1"), title: "A", artist: "B" }] }
          : { kind, items: [{ id: tagId<ArtistId>("qobuz", 7), name: "Beyoncé" }] };
    for (const kind of ["tracks", "albums", "artists"] as const) {
      expect(recogniseImport(serializeCollection(own(kind), "csv")), kind).toBeUndefined();
    }
    expect(recogniseImport("name,artist\nHalo,Beyoncé\n")).toBeUndefined();
    expect(recogniseImport("title,artist,name,kind,platform\nHalo,Beyoncé,x,y,spotify\n")).toBe("soundiiz");
    expect(recogniseImport("Track name,Artist name,Playlist name,Name,Artist,Kind\nHalo,Beyoncé,Mine,x,y,z\n")).toBe(
      "tunemymusic",
    );
    expect(recogniseImport(EXPORTIFY_NEW.replace("\n", ',"Name","Artist","Kind"\n'))).toBe("spotify");
    expect(recogniseImport("Shazam Library\nTitle,Artist,Name,Kind\nHalo,Beyoncé,x,y\n")).toBe("shazam");
  });

  it("reads only the start of the content: a 31 MB file of one line is told in a moment", () => {
    const line = "title,artist," + "x".repeat(31 * 1024 * 1024);
    const started = Date.now();
    expect(recogniseImport(line)).toBeUndefined();
    expect(recogniseImport(`Name,Artist,Kind,${line}`)).toBe("apple-text");
    expect(Date.now() - started).toBeLessThan(200);
  });
});

describe("effectiveImportFormat", () => {
  it("reads a csv or text file as the tool's format, but never overrides an explicit one", () => {
    expect(effectiveImportFormat(SHAZAM, "csv")).toBe("shazam");
    expect(effectiveImportFormat(SOUNDIIZ, "csv")).toBe("soundiiz");
    expect(effectiveImportFormat(TUNEMYMUSIC, "csv")).toBe("tunemymusic");
    expect(effectiveImportFormat(APPLE_TEXT, "text")).toBe("apple-text");
    expect(effectiveImportFormat(SOUNDIIZ, "text")).toBe("text");
    expect(effectiveImportFormat(SHAZAM, "soundiiz")).toBe("soundiiz");
    expect(effectiveImportFormat(SHAZAM, "json")).toBe("json");
  });
});

describe("apple-xml", () => {
  it("reads a one-playlist export in the playlist's order", () => {
    expect(listsIn(ONE_PLAYLIST, "apple-xml")).toEqual([{ name: "Road trip", count: 3 }]);
    expect(parseForeign(ONE_PLAYLIST, "apple-xml")).toEqual([
      { title: "Merry Christmas, Mr. Lawrence", artist: "坂本龍一", album: "Merry Christmas, Mr. Lawrence" },
      { title: "Halo", artist: "Beyoncé", album: "I Am... Sasha Fierce" },
      { title: "Glósóli", artist: "Sigur Rós", album: "Takk..." },
    ]);
  });

  it("reads every song of a library with several playlists, and one list by name", () => {
    expect(parseForeign(LIBRARY, "apple-xml").map((t) => t.title)).toEqual([
      "Dancing Queen & Co",
      "Café del Mar",
      "Halo",
      "Glósóli",
    ]);
    expect(parseForeign(LIBRARY, "apple-xml", { list: "Morning" }).map((t) => t.title)).toEqual([
      "Halo",
      "Dancing Queen & Co",
    ]);
    expect(parseForeign(LIBRARY, "apple-xml", { list: "evening" }).map((t) => t.title)).toEqual(["Glósóli"]);
  });

  it("lists the playlists, leaving out the master library, folders and built-in ones", () => {
    expect(listsIn(LIBRARY, "apple-xml")).toEqual([
      { name: "Morning", count: 2 },
      { name: "Evening", count: 1 },
    ]);
  });

  it("leaves out podcasts, films, TV programmes, voice memos and books", () => {
    const titles = parseForeign(LIBRARY, "apple-xml").map((t) => t.title);
    for (const gone of ["Episode 12", "Some Film", "S01E01", "New Recording 3", "Chapter One"]) {
      expect(titles).not.toContain(gone);
    }
  });

  it("decodes the five entities and numeric references, and ignores a DOCTYPE and entity declarations without expanding them", () => {
    const doc = (title: string, doctype = ""): string =>
      `<?xml version="1.0"?>${doctype}<plist version="1.0"><dict><key>Tracks</key><dict>` +
      `${track(1, title, "A", "B")}</dict></dict></plist>`;
    expect(parseForeign(doc("&amp;&lt;&gt;&quot;&apos; &#38; &#x26; &#233; &#x1F3B5;"), "apple-xml")[0]!.title).toBe(
      `&<>"' & & é 🎵`,
    );
    expect(parseForeign(doc("a &#0; b &#xD800; c &#1114112; d"), "apple-xml")[0]!.title).toBe(
      "a � b � c � d",
    );
    expect(parseForeign(doc("&nope; &lol9;"), "apple-xml")[0]!.title).toBe("&nope; &lol9;");

    const lol =
      '<!DOCTYPE lolz [ <!ENTITY lol "lol"> <!ENTITY lol1 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">' +
      Array.from({ length: 8 }, (_, i) => `<!ENTITY lol${i + 2} "${"&lol" + (i + 1) + ";"}${"&lol" + (i + 1) + ";"}">`).join("") +
      " <!-- a ] > comment --> ]>";
    const started = Date.now();
    const parsed = parseForeign(doc("&lol9;", lol), "apple-xml");
    expect(Date.now() - started).toBeLessThan(500);
    expect(parsed[0]!.title).toBe("&lol9;");
    expect(JSON.stringify(parsed)).not.toContain("lollol");
  });

  it("refuses nesting deeper than 64, an unclosed tag and a file that is not a property list, saying what is wrong", () => {
    const wrap = (body: string): string => `<plist><dict><key>Tracks</key><dict>${body}</dict></dict></plist>`;
    const deep = (n: number): string => "<array>".repeat(n) + "</array>".repeat(n);
    expect(MAX_XML_DEPTH).toBe(64);
    expect(() => parseForeign(`<plist><dict><key>Other</key>${deep(100)}</dict></plist>`, "apple-xml")).toThrow(
      "This file is nested too deeply to be a music library.",
    );
    expect(() => parseForeign(`<plist><dict><key>Other</key>${deep(30)}</dict></plist>`, "apple-xml")).toThrow(
      "No songs could be read from this Apple Music / iTunes library (XML) file.",
    );
    expect(() => parseForeign(wrap("<key>1</key><dict><key>Name</key><string>x</string>"), "apple-xml")).toThrow(
      /This is not a music library file: .*closes/,
    );
    expect(() => parseForeign("<plist><dict><key>Tracks</key><dict>", "apple-xml")).toThrow(
      /This is not a music library file: .*never closed/,
    );
    expect(() => parseForeign("<plist><dict></dict></plist> junk", "apple-xml")).toThrow(
      /This is not a music library file: .*after the end/,
    );
    expect(() => parseForeign("<html><body/></html>", "apple-xml")).toThrow(
      /This is not a music library file: .*not a property list/,
    );
    expect(() => parseForeign("<plist><array/></plist>", "apple-xml")).toThrow(
      /This is not a music library file: .*dictionary/,
    );
    expect(() => parseForeign("not xml at all", "apple-xml")).toThrow(/This is not a music library file/);
  });

  it("reads a 50,000-track library without taking long", () => {
    const parts: string[] = [XML_HEAD, "<key>Tracks</key><dict>"];
    const items: string[] = [];
    for (let i = 1; i <= 50_000; i += 1) {
      parts.push(
        track(
          i,
          `Song ${i} &amp; more`,
          `Artist ${i % 500}`,
          `Album ${i % 3000}`,
          "<key>Kind</key><string>MPEG audio file</string><key>Size</key><integer>4242424</integer>" +
            "<key>Total Time</key><integer>215000</integer><key>Date Added</key><date>2020-01-01T10:00:00Z</date>" +
            "<key>Persistent ID</key><string>0123456789ABCDEF</string><key>Location</key><string>file:///Users/me/Music/a.mp3</string>",
        ),
      );
      items.push(`<dict><key>Track ID</key><integer>${i}</integer></dict>`);
    }
    parts.push("</dict><key>Playlists</key><array><dict><key>Name</key><string>All</string><key>Playlist Items</key><array>");
    parts.push(...items, "</array></dict></array></dict></plist>");
    const content = parts.join("\n");
    const started = Date.now();
    const songs = parseForeign(content, "apple-xml");
    const elapsed = Date.now() - started;
    expect(songs).toHaveLength(50_000);
    expect(songs[49_999]).toEqual({ title: "Song 50000 & more", artist: "Artist 0", album: "Album 2000" });
    expect(elapsed).toBeLessThan(5000);
  });
});

describe("apple-text", () => {
  it("reads Name, Artist and Album by their column names, with CR, LF or CRLF line ends", () => {
    const expected = [
      { title: "Halo", artist: "Beyoncé", album: "I Am... Sasha Fierce" },
      { title: 'He said "hi", then left', artist: "Sigur Rós", album: "Takk..." },
      { title: "Merry Christmas", artist: "坂本龍一", album: "Merry Christmas" },
    ];
    for (const end of ["\n", "\r", "\r\n"]) {
      expect(parseForeign(APPLE_TEXT.replace(/\n/g, end), "apple-text")).toEqual(expected);
    }
    const reordered = "Album\tGenre\tTime\tArtist\tName\nTakk...\tRock\t4:01\tSigur Rós\tGlósóli\n";
    expect(parseForeign(reordered, "apple-text")).toEqual([
      { title: "Glósóli", artist: "Sigur Rós", album: "Takk..." },
    ]);
  });

  it("keeps a title holding a comma or quotes", () => {
    const [, second] = parseForeign(APPLE_TEXT, "apple-text");
    expect(second!.title).toBe('He said "hi", then left');
    const lone = "Name\tArtist\tAlbum\tTime\tGenre\n\"Quoted\"\tA\tB\t1:00\tC\n";
    expect(parseForeign(lone, "apple-text")[0]!.title).toBe('"Quoted"');
  });
});

describe("shazam", () => {
  it("skips the first line, reads Title and Artist, and reads a song recognised twice once", () => {
    expect(parseForeign(SHAZAM, "shazam")).toEqual([
      { title: "Halo", artist: "Beyoncé" },
      { title: "Glósóli, live", artist: "Sigur Rós" },
      { title: "Merry Christmas", artist: "坂本龍一" },
    ]);
    const keyless = "Shazam Library\r\nTitle,Artist\r\nHalo,Beyoncé\r\nhalo,BEYONCÉ\r\nOther,Beyoncé\r\n";
    expect(parseForeign(keyless, "shazam").map((t) => t.title)).toEqual(["Halo", "Other"]);
    expect(listsIn(SHAZAM, "shazam")).toEqual([{ name: "(unnamed)", count: 3 }]);
  });
});

describe("tunemymusic", () => {
  it("reads Track name, Artist name, Album and ISRC", () => {
    expect(parseForeign(TUNEMYMUSIC, "tunemymusic")).toEqual([
      { title: "Halo", artist: "Beyoncé", album: "I Am... Sasha Fierce", isrc: "USSM10802700" },
      { title: "Glósóli, live", artist: "Sigur Rós", album: "Takk..." },
      { title: "Merry Christmas", artist: "坂本龍一", album: "Merry Christmas", isrc: "JPPC09000001" },
    ]);
    const semicolons = "Track name;Artist name;Playlist name\nHalo;Beyoncé;Mine\n";
    expect(parseForeign(semicolons, "tunemymusic")).toEqual([{ title: "Halo", artist: "Beyoncé" }]);
  });

  it("lists its playlists and reads one by name", () => {
    expect(listsIn(TUNEMYMUSIC, "tunemymusic")).toEqual([
      { name: "Road trip", count: 2 },
      { name: "Calm", count: 2 },
    ]);
    expect(parseForeign(TUNEMYMUSIC, "tunemymusic", { list: "calm" }).map((t) => t.title)).toEqual([
      "Merry Christmas",
      "Halo",
    ]);
  });
});

describe("soundiiz", () => {
  it("reads title, artist, album and isrc, keeping a comma-joined credit whole", () => {
    const [stay, september] = parseForeign(SOUNDIIZ, "soundiiz");
    expect(stay).toEqual({ title: "Stay", artist: "Sam Smith, Kim Petras", album: "Unholy", isrc: "GBUM72205000" });
    expect(september).toEqual({
      title: 'September (Remix "2024")',
      artist: "Earth, Wind & Fire",
      album: "Greatest, Hits",
      isrc: "USSM17800001",
    });
  });

  it("reads a quoted field holding a comma, a doubled quote and a line break", () => {
    const songs = parseForeign(SOUNDIIZ, "soundiiz");
    expect(songs[2]).toEqual({ title: "Line\nBreak", artist: "Sigur Rós", album: "Takk..." });
    expect(songs[3]!.artist).toBe("坂本龍一");
  });
});

describe("errors and the shared surface", () => {
  it("a file in which no row could be read is an error naming the format", () => {
    expect(() => parseForeign("Title,Artist,Platform\n,,spotify\n", "soundiiz")).toThrow(
      "No songs could be read from this Soundiiz (CSV) file.",
    );
    expect(() => parseForeign("Shazam Library\nTitle,Artist\n", "shazam")).toThrow(
      "No songs could be read from this Shazam library (CSV) file.",
    );
    expect(() => parseForeign("", "apple-text")).toThrow("No songs could be read from this Apple Music playlist (text) file.");
  });

  it("an unknown list name is an error listing the names the file has", () => {
    expect(() => parseForeign(TUNEMYMUSIC, "tunemymusic", { list: "Gym" })).toThrow(
      'No list called "Gym" in this file; it has: Road trip, Calm.',
    );
    expect(() => parseForeign(LIBRARY, "apple-xml", { list: "Gym" })).toThrow(
      'No list called "Gym" in this file; it has: Morning, Evening.',
    );
  });

  it("parseCollection reads a new format, and refuses it for albums or artists", () => {
    expect(parseCollection(SOUNDIIZ, "csv", "tracks").items).toHaveLength(4);
    expect(parseCollection(TUNEMYMUSIC, "tunemymusic", "tracks", { list: "Calm" }).items).toHaveLength(2);
    expect(() => parseCollection(SHAZAM, "shazam", "albums")).toThrow(
      "A Shazam library (CSV) export holds tracks; import it into favourite tracks or a playlist",
    );
    expect(() => parseCollection(SHAZAM, "csv", "artists")).toThrow(/holds tracks/);
  });

  it("IMPORT_FORMAT_LABELS has a label for every import format", () => {
    expect(Object.keys(IMPORT_FORMAT_LABELS).sort()).toEqual([...IMPORT_FORMATS].sort());
    expect(IMPORT_FORMAT_LABELS["spotify"]).toBe("Spotify (Exportify CSV)");
    expect(IMPORT_FORMAT_LABELS["apple-xml"]).toBe("Apple Music / iTunes library (XML)");
  });
});

// --- Fix round 1 -------------------------------------------------------------

const lib = (tracks: number, playlists: string): string =>
  `${XML_HEAD}<key>Tracks</key><dict>` +
  Array.from({ length: tracks }, (_, i) => track(i + 1, `Song ${i + 1}`, `Artist ${i + 1}`, "Album")).join("") +
  `</dict><key>Playlists</key><array>${playlists}</array></dict></plist>`;
const pl = (name: string, ids: number[], flags = ""): string =>
  `<dict><key>Name</key><string>${name}</string>${flags}<key>Playlist Items</key><array>` +
  ids.map((id) => `<dict><key>Track ID</key><integer>${id}</integer></dict>`).join("") +
  "</array></dict>";

describe("a library or a playlist export (xml)", () => {
  it("reads a library with a master playlist whole, even with one user playlist", () => {
    const xml = lib(
      4,
      pl("Library", [1, 2, 3, 4], "<key>Master</key><true/>") +
        pl("Music", [1], "<key>Distinguished Kind</key><integer>4</integer>") +
        pl("Faves", [3]),
    );
    expect(parseForeign(xml, "apple-xml").map((t) => t.title)).toEqual(["Song 1", "Song 2", "Song 3", "Song 4"]);
    expect(parseForeign(xml, "apple-xml", { list: "Faves" }).map((t) => t.title)).toEqual(["Song 3"]);
  });

  it("reads one playlist, in its order, when there is no master and exactly one user playlist", () => {
    const xml = lib(4, pl("Faves", [3, 1]));
    expect(parseForeign(xml, "apple-xml").map((t) => t.title)).toEqual(["Song 3", "Song 1"]);
  });

  it("reads every song of Tracks when there is no master and two user playlists", () => {
    const xml = lib(4, pl("A", [3]) + pl("B", [1]));
    expect(parseForeign(xml, "apple-xml").map((t) => t.title)).toEqual(["Song 1", "Song 2", "Song 3", "Song 4"]);
  });

  it("gives same-named playlists unique names and reads each by its own", () => {
    const xml = lib(4, pl("Road Trip", [1]) + pl("Road Trip", [2, 3]) + pl("Road Trip", [4]));
    const opened = openForeign(xml, "apple-xml");
    expect(opened.lists).toEqual([
      { name: "Road Trip", count: 1 },
      { name: "Road Trip (2)", count: 2 },
      { name: "Road Trip (3)", count: 1 },
    ]);
    expect(opened.songs("Road Trip (2)").map((t) => t.title)).toEqual(["Song 2", "Song 3"]);
    expect(opened.songs("Road Trip (3)").map((t) => t.title)).toEqual(["Song 4"]);
  });

  it("leaves out a music video (Has Video alone, or the Music Video flag) and a track with neither Name nor Artist", () => {
    const xml =
      `${XML_HEAD}<key>Tracks</key><dict>` +
      track(1, "Plain", "A", "B") +
      track(2, "Clip", "A", "B", "<key>Has Video</key><true/>") +
      track(3, "Video", "A", "B", "<key>Music Video</key><true/>") +
      '<key>4</key><dict><key>Track ID</key><integer>4</integer><key>Album</key><string>Only an album</string></dict>' +
      "</dict></dict></plist>";
    expect(parseForeign(xml, "apple-xml").map((t) => t.title)).toEqual(["Plain"]);
  });
});

describe("openForeign", () => {
  it("hands out fresh arrays and tracks every time, and holds nothing between files", () => {
    const opened = openForeign(LIBRARY, "apple-xml");
    const a = opened.songs();
    a[0]!.title = "MUTATED";
    a.push({ title: "pushed" });
    opened.lists[0]!.name = "MUTATED";
    const b = opened.songs();
    expect(b[0]!.title).toBe("Dancing Queen & Co");
    expect(b).toHaveLength(4);
    expect(opened.songs("Morning")[1]!.title).toBe("Dancing Queen & Co");
    const c = parseForeign(LIBRARY, "apple-xml");
    c[0]!.title = "MUTATED";
    expect(parseForeign(LIBRARY, "apple-xml")[0]!.title).toBe("Dancing Queen & Co");
    expect(openForeign(LIBRARY, "apple-xml").lists[0]!.name).toBe("Morning");
    const t = openForeign(TUNEMYMUSIC, "tunemymusic");
    t.songs()[0]!.title = "MUTATED";
    expect(t.songs()[0]!.title).toBe("Halo");
  });
});

describe("repeats in TuneMyMusic and Shazam files", () => {
  const head = "Track name,Artist name,Album,Playlist name,Type,ISRC\n";

  it("keeps two recordings with the same title and artist but different ISRCs", () => {
    const csv = `${head}Song,Art,A1,Mix,Playlist,ISRC1\nSong,Art,A1 (Live),Chill,Playlist,ISRC2\n`;
    expect(parseForeign(csv, "tunemymusic").map((t) => t.isrc)).toEqual(["ISRC1", "ISRC2"]);
  });

  it("reads the same song once across playlists: equal ISRCs ignoring case and hyphens", () => {
    const csv = `${head}Song,Art,,Mix,Playlist,US-SM1-0802700\nOther title,Other,,Chill,Playlist,ussm10802700\n`;
    expect(parseForeign(csv, "tunemymusic")).toHaveLength(1);
  });

  it("reads one row with an ISRC and one without, same title and artist, once", () => {
    const csv = `${head}Song,Art,,Mix,Playlist,ISRC1\n song ,ART,,Chill,Playlist,\n`;
    expect(parseForeign(csv, "tunemymusic")).toHaveLength(1);
    const reversed = `${head}Song,Art,,Mix,Playlist,\nSong,Art,,Chill,Playlist,ISRC1\n`;
    expect(parseForeign(reversed, "tunemymusic")).toHaveLength(1);
  });

  it("reads the rows of a chosen list as they are, repeats included, as many as the list counts", () => {
    const csv = `${head}Again,X,,Mix,Playlist,\nAgain,X,,Mix,Playlist,\nAgain,X,,Mix,Playlist,\nAgain,X,,Mix,Playlist,\n`;
    expect(listsIn(csv, "tunemymusic")).toEqual([{ name: "Mix", count: 4 }]);
    expect(parseForeign(csv, "tunemymusic", { list: "Mix" })).toHaveLength(4);
    expect(parseForeign(csv, "tunemymusic")).toHaveLength(1);
  });

  it("uses the same sameness rule for a Shazam file without a TrackKey", () => {
    const csv =
      "Shazam Library\nTitle,Artist,ISRC\nSong,Art,ISRC1\nSong,Art,ISRC2\nSong,Art,iSrC1\nsong,art,\n";
    expect(parseForeign(csv, "shazam").map((t) => t.isrc)).toEqual(["ISRC1", "ISRC2"]);
  });
});

describe("table details", () => {
  it("reads a Shazam file that starts directly with its header, and skips the title line when there is one", () => {
    const bare = "Index,TagTime,Title,Artist,URL,TrackKey\n1,2024,Halo,Beyoncé,u,111\n";
    expect(parseForeign(bare, "shazam")).toEqual([{ title: "Halo", artist: "Beyoncé" }]);
    expect(parseForeign(SHAZAM, "shazam")).toHaveLength(3);
  });

  it("ends a row at a lone carriage return in a CSV format", () => {
    const cr = SOUNDIIZ.replace(/\n/g, "\r");
    // The quoted field keeps its own line break (now a CR) inside the quotes.
    const songs = parseForeign(cr, "soundiiz");
    expect(songs.map((t) => t.title)).toEqual(["Stay", 'September (Remix "2024")', "Line\rBreak", "Merry Christmas"]);
    const tmm = TUNEMYMUSIC.replace(/\n/g, "\r");
    expect(parseForeign(tmm, "tunemymusic")).toHaveLength(3);
  });

  it("does not take a tab-separated header of only four columns for Apple Music text", () => {
    expect(recogniseImport("Name\tArtist\tAlbum\tTime\nHalo\tBeyoncé\tX\t3:00\n")).toBeUndefined();
    expect(recogniseImport("Name\tArtist\tAlbum\tTime\tGenre\nHalo\tBeyoncé\tX\t3:00\tPop\n")).toBe("apple-text");
  });

  it("leaves a csv alone when its content is Apple Music text", () => {
    expect(effectiveImportFormat(APPLE_TEXT, "csv")).toBe("csv");
  });
});

describe("decodeImportBytes, more", () => {
  it("reads UTF-16 big-endian with a mark and non-ASCII text", () => {
    expect(decodeImportBytes(utf16("坂本龍一", "be", true))).toBe("坂本龍一");
    expect(decodeImportBytes(utf16("坂本龍一", "le", true))).toBe("坂本龍一");
  });

  /** A legacy encoder built from the decoder itself: each character's byte, found over 0x80-0xFF. */
  const encoderFor = (label: string): ((text: string) => Uint8Array) => {
    const decoder = new TextDecoder(label);
    const byteOf = new Map<string, number>();
    for (let byte = 0x80; byte <= 0xff; byte += 1) {
      const ch = decoder.decode(Uint8Array.of(byte));
      if (!byteOf.has(ch)) byteOf.set(ch, byte);
    }
    return (text) =>
      Uint8Array.from([...text].map((ch) => {
        const code = ch.charCodeAt(0);
        if (code < 0x80) return code;
        const byte = byteOf.get(ch);
        if (byte === undefined) throw new Error(`test helper: ${label} has no ${ch}`);
        return byte;
      }));
  };
  const LEGACY = { "windows-1252": encoderFor("windows-1252"), macintosh: encoderFor("macintosh") };

  const NAMED = [
    "don’t stop",
    "Don’t Stop Me Now",
    "naïve “quoted” title",
    "Beyoncé — Déjà Vu",
    "Sigur Rós – Ágætis byrjun",
    "Motörhead – Överkill",
    "Café del Mar • Volumen Uno",
    "Zoë Keating…",
    "Señor Coconut",
    "Björk - Jóga",
    "François & the Atlas Mountains",
  ];
  for (const text of NAMED) {
    for (const [label, encode] of Object.entries(LEGACY)) {
      it(`reads ${label} back exactly: ${text}`, () => {
        const encoded = encode(text);
        expect(() => new TextDecoder("utf-8", { fatal: true }).decode(encoded)).toThrow();
        expect(decodeImportBytes(encoded)).toBe(text);
      });
    }
  }

  it("counts a modifier letter as odd: Windows-1252 bytes whose Mac reading has a circumflex accent", () => {
    // In the Mac reading "ö" becomes "ˆ", a modifier letter; "½" reads as a letter there and as a symbol in Windows'.
    expect(decodeImportBytes(LEGACY["windows-1252"]("Björk ½ live"))).toBe("Björk ½ live");
  });

  it("known limit: a dash between two letters, and a lone capital that reads as punctuation, are not told apart", () => {
    // "–" between two letters reads as a letter in the other table, which then wins (or ties to Windows).
    expect(decodeImportBytes(LEGACY["windows-1252"]("Jay–Z"))).toBe("JayñZ");
    expect(decodeImportBytes(LEGACY.macintosh("Jay–Z"))).toBe("JayÐZ");
    // The Mac "Ö" is Windows' "…", odd in neither place: the tie goes to Windows.
    expect(decodeImportBytes(LEGACY.macintosh("Blue Öyster Cult"))).toBe("Blue …yster Cult");
    expect(decodeImportBytes(LEGACY["windows-1252"]("Blue Öyster Cult"))).toBe("Blue Öyster Cult");
  });

  it("reads a table of cases exactly: ASCII, UTF-8 with accents or CJK, with a mark, UTF-16 of either order, and nothing", () => {
    const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
    const ascii = "title,artist\nHalo,Beyonce\n".repeat(20);
    const cases: Array<[string, Uint8Array, string]> = [
      ["plain ASCII", utf8(ascii), ascii],
      ["UTF-8 with accents", utf8("Beyoncé — Déjà Vu, Sigur Rós"), "Beyoncé — Déjà Vu, Sigur Rós"],
      ["UTF-8 with CJK", utf8("坂本龍一 – 戦場のメリークリスマス"), "坂本龍一 – 戦場のメリークリスマス"],
      ["UTF-8 with a mark", Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8("Zoë Keating…")]), "Zoë Keating…"],
      ["UTF-16 LE with a mark", utf16("Señor Coconut “x”", "le", true), "Señor Coconut “x”"],
      ["UTF-16 BE with a mark", utf16("Señor Coconut “x”", "be", true), "Señor Coconut “x”"],
      ["UTF-16 LE without a mark, mostly ASCII", utf16("Track name,Artist\nJóga,Björk\n", "le", false), "Track name,Artist\nJóga,Björk\n"],
      ["UTF-16 BE without a mark, mostly ASCII", utf16("Track name,Artist\nJóga,Björk\n", "be", false), "Track name,Artist\nJóga,Björk\n"],
      ["nothing", new Uint8Array(), ""],
    ];
    for (const [what, input, expected] of cases) {
      expect(decodeImportBytes(input), what).toBe(expected);
    }
  });

  it("keeps a UTF-8 file with one invalid byte in the middle as UTF-8, with one replacement mark", () => {
    const head = new TextEncoder().encode("Sigur Rós,Ágætis byrjun\nBeyoncé,Déjà Vu\n");
    const tail = new TextEncoder().encode("Björk,Jóga\nZoë Keating,Into the Trees\n");
    const decoded = decodeImportBytes(Uint8Array.from([...head, 0xff, ...tail]));
    expect(decoded).toBe("Sigur Rós,Ágætis byrjun\nBeyoncé,Déjà Vu\n�Björk,Jóga\nZoë Keating,Into the Trees\n");
    expect([...decoded].filter((ch) => ch === "�")).toHaveLength(1);
  });

  it("does not take a legacy file for UTF-8", () => {
    for (const [label, encode] of Object.entries(LEGACY)) {
      const decoded = decodeImportBytes(encode("Sigur Rós – Ágætis byrjun\nBeyoncé — Déjà Vu\nBjörk - Jóga\n"));
      expect(decoded, label).not.toContain("�");
      expect(decoded, label).toBe("Sigur Rós – Ágætis byrjun\nBeyoncé — Déjà Vu\nBjörk - Jóga\n");
    }
  });

  it("chooses between the legacy encodings for 30 MB of mixed bytes quickly", () => {
    const size = 30 * 1024 * 1024;
    const data = new Uint8Array(size);
    let seed = 12345;
    for (let i = 0; i < size; i += 1) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      // Half high bytes, half printable ASCII, never a zero.
      const roll = seed >>> 24;
      data[i] = roll < 128 ? 0x80 + roll : 0x20 + (roll % 0x5e);
    }
    const started = Date.now();
    const text = decodeImportBytes(data);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(text.length).toBe(size);
  });
});

describe("chooseImportFormat", () => {
  it("lets the given format win over content and extension", () => {
    expect(chooseImportFormat("json", SOUNDIIZ, "x.csv")).toBe("json");
  });

  it("recognises by content before the extension", () => {
    expect(chooseImportFormat(undefined, SOUNDIIZ, "export.txt")).toBe("soundiiz");
    expect(chooseImportFormat(undefined, LIBRARY, "library.csv")).toBe("apple-xml");
  });

  it("falls back to the extension, including .xml for an Apple library", () => {
    expect(chooseImportFormat(undefined, "a - b", "songs.txt")).toBe("text");
    expect(chooseImportFormat(undefined, "a - b", "songs.TEXT")).toBe("text");
    expect(chooseImportFormat(undefined, "x", "list.m3u8")).toBe("m3u");
    expect(chooseImportFormat(undefined, "{}", "data.json")).toBe("json");
    expect(chooseImportFormat(undefined, "id\n", "data.csv")).toBe("csv");
    expect(chooseImportFormat(undefined, "<x/>", "Library.xml")).toBe("apple-xml");
  });

  it("is undefined when nothing tells, or there is no file name", () => {
    expect(chooseImportFormat(undefined, "a - b", "songs.dat")).toBeUndefined();
    expect(chooseImportFormat(undefined, "a - b", undefined)).toBeUndefined();
  });
});

describe("describeRead", () => {
  it("says what the file was read as", () => {
    expect(describeRead("soundiiz", { lists: [{ name: "(unnamed)", count: 2 }], all: 2 }, undefined)).toEqual([
      "Read as: Soundiiz (CSV)",
    ]);
    expect(describeRead("json", undefined, undefined)).toEqual(["Read as: JSON"]);
  });
});

// --- Fix wave ----------------------------------------------------------------

describe("foreignKindRefusal", () => {
  it("refuses a foreign format for albums or artists with the existing message, and nothing else", () => {
    const tail = " export holds tracks; import it into favourite tracks or a playlist";
    expect(foreignKindRefusal("apple-xml", "albums")).toBe(`An Apple Music / iTunes library (XML)${tail}`);
    expect(foreignKindRefusal("apple-text", "artists")).toBe(`An Apple Music playlist (text)${tail}`);
    expect(foreignKindRefusal("shazam", "artists")).toBe(`A Shazam library (CSV)${tail}`);
    expect(foreignKindRefusal("tunemymusic", "albums")).toBe(`A TuneMyMusic (CSV)${tail}`);
    expect(foreignKindRefusal("soundiiz", "albums")).toBe(`A Soundiiz (CSV)${tail}`);
    expect(foreignKindRefusal("apple-xml", "tracks")).toBeUndefined();
    for (const format of ["json", "csv", "text", "m3u", "spotify"] as const) {
      expect(foreignKindRefusal(format, "albums"), format).toBeUndefined();
    }
  });
});

describe("what all of a file is (openForeign's all and library)", () => {
  it("a library of 4 songs with playlists of 2 and 1: all is 4, and it is a whole library", () => {
    const xml = lib(
      4,
      pl("Library", [1, 2, 3, 4], "<key>Master</key><true/>") + pl("Two", [1, 2]) + pl("One", [3]),
    );
    const opened = openForeign(xml, "apple-xml");
    expect(opened.lists).toEqual([
      { name: "Two", count: 2 },
      { name: "One", count: 1 },
    ]);
    expect(opened.all).toBe(4);
    expect(opened.songs()).toHaveLength(4);
    expect(opened.library).toBe(true);
    expect(hasListChoice(opened.lists, opened.all)).toBe(true);
  });

  it("a library with one user playlist: a choice between the library and the playlist", () => {
    const xml = lib(4, pl("Library", [1, 2, 3, 4], "<key>Master</key><true/>") + pl("Faves", [3]));
    const opened = openForeign(xml, "apple-xml");
    expect(opened.lists).toEqual([{ name: "Faves", count: 1 }]);
    expect(opened.all).toBe(4);
    expect(hasListChoice(opened.lists, opened.all)).toBe(true);
  });

  it("a one-playlist export: all is that playlist, no choice, not a whole library", () => {
    const opened = openForeign(ONE_PLAYLIST, "apple-xml");
    expect(opened.all).toBe(3);
    expect(opened.library).toBe(false);
    expect(hasListChoice(opened.lists, opened.all)).toBe(false);
  });

  it("TuneMyMusic with a song in two lists: all counts it once", () => {
    const opened = openForeign(TUNEMYMUSIC, "tunemymusic");
    expect(opened.lists.map((list) => list.count)).toEqual([2, 2]);
    expect(opened.all).toBe(3);
    expect(opened.songs()).toHaveLength(3);
    expect(opened.library).toBe(false);
  });

  it("a file of one list (Shazam, Soundiiz, Apple text): no choice", () => {
    for (const [content, format] of [[SHAZAM, "shazam"], [SOUNDIIZ, "soundiiz"], [APPLE_TEXT, "apple-text"]] as const) {
      const opened = openForeign(content, format);
      expect(opened.all, format).toBe(opened.songs().length);
      expect(hasListChoice(opened.lists, opened.all), format).toBe(false);
    }
  });
});

describe("lists with no name", () => {
  const head = "Playlist name,Type,Track name,Artist name,ISRC\n";
  const TMM =
    head +
    "Road trip,Playlist,Halo,Beyoncé,\n" +
    ",Favorite,Jóga,Björk,\n" +
    ",Favorite,Hyperballad,Björk,\n" +
    "Chill,Playlist,Glósóli,Sigur Rós,\n";

  it("a TuneMyMusic group with no playlist name takes its Type as a name, and each list reads alone", () => {
    const opened = openForeign(TMM, "tunemymusic");
    expect(opened.lists).toEqual([
      { name: "Road trip", count: 1 },
      { name: "Favorite", count: 2 },
      { name: "Chill", count: 1 },
    ]);
    expect(opened.all).toBe(4);
    expect(opened.songs("Road trip").map((t) => t.title)).toEqual(["Halo"]);
    expect(opened.songs("Favorite").map((t) => t.title)).toEqual(["Jóga", "Hyperballad"]);
    expect(opened.songs("favorite").map((t) => t.title)).toEqual(["Jóga", "Hyperballad"]);
    expect(opened.songs("Chill").map((t) => t.title)).toEqual(["Glósóli"]);
    expect(opened.songs()).toHaveLength(4);
  });

  it("an unnamed group with no Type is (unnamed); two unnamed groups, and a list already called so, get unique names", () => {
    const csv =
      head +
      ",,Halo,Beyoncé,\n" +
      ",Favorite,Jóga,Björk,\n" +
      "Favorite,Playlist,Glósóli,Sigur Rós,\n" +
      "(unnamed),Playlist,Hoppípolla,Sigur Rós,\n";
    const opened = openForeign(csv, "tunemymusic");
    expect(opened.lists).toEqual([
      { name: "(unnamed)", count: 1 },
      { name: "Favorite", count: 1 },
      { name: "Favorite (2)", count: 1 },
      { name: "(unnamed) (2)", count: 1 },
    ]);
    expect(opened.songs("(unnamed)").map((t) => t.title)).toEqual(["Halo"]);
    expect(opened.songs("Favorite").map((t) => t.title)).toEqual(["Jóga"]);
    expect(opened.songs("Favorite (2)").map((t) => t.title)).toEqual(["Glósóli"]);
    expect(opened.songs("(unnamed) (2)").map((t) => t.title)).toEqual(["Hoppípolla"]);
  });

  it("a library playlist with no name is (unnamed), two of them made unique", () => {
    const xml = lib(3, pl("", [1]) + pl("", [2, 3]));
    const opened = openForeign(xml, "apple-xml");
    expect(opened.lists).toEqual([
      { name: "(unnamed)", count: 1 },
      { name: "(unnamed) (2)", count: 2 },
    ]);
    expect(opened.songs("(unnamed) (2)").map((t) => t.title)).toEqual(["Song 2", "Song 3"]);
  });

  it("a file of one list names it (unnamed)", () => {
    expect(listsIn(SOUNDIIZ, "soundiiz")).toEqual([{ name: "(unnamed)", count: 4 }]);
  });
});

describe("describeRead with what all reads", () => {
  it("names the lists and how many songs everything is, whenever there is a real choice", () => {
    const lists = ["A", "B", "C", "D", "E"].map((name) => ({ name, count: 1 }));
    expect(describeRead("apple-xml", { lists, all: 120 }, undefined)).toEqual([
      "Read as: Apple Music / iTunes library (XML)",
      'It holds 5 lists (A, B, C...); everything in it was read: 120 songs. Use --list "<name>" for one.',
    ]);
    expect(describeRead("apple-xml", { lists: [{ name: "Faves", count: 1 }], all: 4 }, undefined)[1]).toBe(
      'It holds 1 list (Faves); everything in it was read: 4 songs. Use --list "<name>" for one.',
    );
    expect(describeRead("tunemymusic", { lists: [{ name: "Mix", count: 4 }], all: 1 }, undefined)[1]).toBe(
      'It holds 1 list (Mix); everything in it was read: 1 song. Use --list "<name>" for one.',
    );
  });

  it("adds nothing when a list was chosen or the file is one list", () => {
    const lists = [{ name: "A", count: 1 }, { name: "B", count: 1 }];
    expect(describeRead("apple-xml", { lists, all: 2 }, "A")).toHaveLength(1);
    expect(describeRead("apple-xml", { lists: [{ name: "A", count: 3 }], all: 3 }, undefined)).toHaveLength(1);
    expect(describeRead("json", undefined, undefined)).toEqual(["Read as: JSON"]);
  });
});

describe("readForCommandLine", () => {
  it("reads the songs and says what was read, from one opening of the file", () => {
    const read = readForCommandLine(LIBRARY, "apple-xml", "tracks", undefined);
    expect(read.songs.map((t) => t.title)).toEqual(["Dancing Queen & Co", "Café del Mar", "Halo", "Glósóli"]);
    expect(read.lines).toEqual([
      "Read as: Apple Music / iTunes library (XML)",
      'It holds 2 lists (Morning, Evening); everything in it was read: 4 songs. Use --list "<name>" for one.',
    ]);
    const one = readForCommandLine(LIBRARY, "apple-xml", "tracks", "Evening");
    expect(one.songs.map((t) => t.title)).toEqual(["Glósóli"]);
    expect(one.lines).toEqual(["Read as: Apple Music / iTunes library (XML)"]);
  });

  it("takes --list for a library with one playlist, and refuses it for a file of one list", () => {
    const xml = lib(4, pl("Library", [1, 2, 3, 4], "<key>Master</key><true/>") + pl("Faves", [3]));
    expect(readForCommandLine(xml, "apple-xml", "tracks", "Faves").songs.map((t) => t.title)).toEqual(["Song 3"]);
    for (const [content, format] of [[SHAZAM, "shazam"], [ONE_PLAYLIST, "apple-xml"]] as const) {
      expect(() => readForCommandLine(content, format, "tracks", "x"), format).toThrow(
        "This file holds one list; --list is for a file that holds several.",
      );
    }
  });

  it("refuses albums and artists", () => {
    expect(() => readForCommandLine(SHAZAM, "shazam", "albums", undefined)).toThrow(
      "A Shazam library (CSV) export holds tracks; import it into favourite tracks or a playlist",
    );
  });
});
