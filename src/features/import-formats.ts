/**
 * Reading files that other tools wrote: Apple Music / iTunes (a library XML or
 * a playlist as text), Shazam, TuneMyMusic and Soundiiz -- plus the first steps
 * every import takes: decoding a file's bytes and recognising its format from
 * its content.
 *
 * Pure, and free of any `node:` import: the page bundles it. A file is
 * untrusted input, so nothing in it is ever executed, fetched or expanded; each
 * reader is linear in the file's size with bounded nesting, skips a row it
 * cannot read, and says what is wrong when no row could be read.
 *
 * The CSV reader and the Exportify header check live here (and are re-exported
 * by `import-export.ts`) so that this module imports nothing from it but types.
 */

import type { CollectionKind, ImportFormat, ParsedTrack } from "./import-export.js";
import { LEAF, MAX_XML_DEPTH, looksLikePlist, readPlist, type Shape, type Value } from "./plist.js";

export const FOREIGN_FORMATS = [
  "apple-xml",
  "apple-text",
  "shazam",
  "tunemymusic",
  "soundiiz",
] as const;
export type ForeignFormat = (typeof FOREIGN_FORMATS)[number];

/** The words each import format goes by, on the page and on the command line. */
export const IMPORT_FORMAT_LABELS: Record<ImportFormat, string> = {
  json: "JSON",
  csv: "CSV",
  text: "Plain text",
  m3u: "M3U",
  spotify: "Spotify (Exportify CSV)",
  "apple-xml": "Apple Music / iTunes library (XML)",
  "apple-text": "Apple Music playlist (text)",
  shazam: "Shazam library (CSV)",
  tunemymusic: "TuneMyMusic (CSV)",
  soundiiz: "Soundiiz (CSV)",
};

export { MAX_XML_DEPTH };

const isForeign = (format: ImportFormat): format is ForeignFormat =>
  (FOREIGN_FORMATS as readonly string[]).includes(format);

/**
 * Why a file of one of the formats above cannot go to favourite albums or
 * artists (they hold tracks); undefined for tracks, or for any other format.
 */
export function foreignKindRefusal(format: ImportFormat, kind: CollectionKind): string | undefined {
  if (!isForeign(format) || kind === "tracks") return undefined;
  const label = IMPORT_FORMAT_LABELS[format];
  return `${/^[aeiou]/i.test(label) ? "An" : "A"} ${label} export holds tracks; import it into favourite tracks or a playlist`;
}

// --- Bytes to text ----------------------------------------------------------

/**
 * Bytes to text: UTF-8 (with or without a mark), UTF-16 either order (by its
 * mark, or by its zero bytes); bytes that are not valid UTF-8 are still read
 * as UTF-8 when they mostly are (a stray byte becomes one replacement mark),
 * else as Windows-1252 or the old Mac encoding, whichever reads more like
 * text. The result never starts with a byte-order mark.
 */
export function decodeImportBytes(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const b0 = bytes[0];
  const b1 = bytes[1];
  let text: string;
  if (b0 === 0xef && b1 === 0xbb && bytes[2] === 0xbf) {
    text = new TextDecoder("utf-8").decode(bytes);
  } else if (b0 === 0xff && b1 === 0xfe) {
    text = new TextDecoder("utf-16le").decode(bytes);
  } else if (b0 === 0xfe && b1 === 0xff) {
    text = new TextDecoder("utf-16be").decode(bytes);
  } else {
    const sample = Math.min(bytes.length, 1000);
    let zerosOdd = 0;
    let zerosEven = 0;
    for (let i = 0; i < sample; i += 1) {
      if (bytes[i] === 0) {
        if (i % 2 === 1) zerosOdd += 1;
        else zerosEven += 1;
      }
    }
    if (zerosOdd * 4 >= sample) {
      text = new TextDecoder("utf-16le").decode(bytes);
    } else if (zerosEven * 4 >= sample) {
      text = new TextDecoder("utf-16be").decode(bytes);
    } else {
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        text = mostlyUtf8(bytes) ?? decodeLegacy(bytes);
      }
    }
  }
  return stripBom(text);
}

/**
 * Bytes that are not valid UTF-8, read as UTF-8 anyway when they mostly are:
 * at least one valid character beyond ASCII, and at least three for each
 * invalid sequence (which becomes a replacement mark). Undefined otherwise.
 */
function mostlyUtf8(bytes: Uint8Array): string | undefined {
  const text = new TextDecoder("utf-8").decode(bytes);
  let bad = 0;
  let good = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80 || (code >= 0xdc00 && code <= 0xdfff)) continue; // ASCII, or the second half of a pair
    if (code === 0xfffd) bad += 1;
    else good += 1;
  }
  return good >= 1 && good >= 3 * bad ? text : undefined;
}

// How each byte reads in a legacy encoding, as bit flags.
const LETTER = 1;
const UPPER = 2;
const LOWER = 4;
/** Odd wherever it is: neither a letter nor typographic, or a letter names rarely hold. */
const ODD = 8;
/** Typographic punctuation, odd between two letters. */
const TYPOGRAPHIC = 16;
/** The curly apostrophe: typographic, and at home between two letters. */
const APOSTROPHE = 32;

const TYPOGRAPHIC_CHARACTERS = new Set("–—‘’“”…•");
const RARE_LETTERS = new Set("ŠšŽžŸƒÿıﬁﬂ");

/** The flags of each of the 256 bytes in one encoding; undefined when the platform lacks it. */
function classTable(label: string): Uint8Array | undefined {
  const decoder = ((): InstanceType<typeof TextDecoder> | undefined => {
    try {
      return new TextDecoder(label);
    } catch {
      return undefined;
    }
  })();
  if (decoder === undefined) return undefined;
  const table = new Uint8Array(256);
  for (let byte = 0; byte < 256; byte += 1) {
    const ch = decoder.decode(Uint8Array.of(byte));
    let flags = 0;
    // A modifier letter (ˆ ˜) is no letter here.
    if (/^[\p{L}]$/u.test(ch) && !/^\p{Lm}$/u.test(ch)) flags |= LETTER;
    if (/^[\p{Lu}\p{Lt}]$/u.test(ch)) flags |= UPPER;
    if (/^\p{Ll}$/u.test(ch)) flags |= LOWER;
    if (TYPOGRAPHIC_CHARACTERS.has(ch)) flags |= TYPOGRAPHIC;
    if (ch === "’") flags |= APOSTROPHE;
    if (RARE_LETTERS.has(ch) || (flags & (LETTER | TYPOGRAPHIC)) === 0) flags |= ODD;
    table[byte] = flags;
  }
  return table;
}

let legacyTables: { windows: Uint8Array | undefined; mac: Uint8Array | undefined } | undefined;

/**
 * How many bytes beyond ASCII read oddly in an encoding: neither a letter nor
 * typographic, a rare letter, a capital straight after a small letter, or
 * typographic punctuation (but the curly apostrophe) between two letters.
 */
function oddBytes(bytes: Uint8Array, table: Uint8Array): number {
  let odd = 0;
  const last = bytes.length - 1;
  for (let i = 0; i <= last; i += 1) {
    const byte = bytes[i]!;
    if (byte < 0x80) continue;
    const flags = table[byte]!;
    if ((flags & ODD) !== 0) {
      odd += 1;
      continue;
    }
    const before = i > 0 ? table[bytes[i - 1]!]! : 0;
    if ((flags & UPPER) !== 0 && (before & LOWER) !== 0) {
      odd += 1;
    } else if ((flags & TYPOGRAPHIC) !== 0 && (flags & APOSTROPHE) === 0 && (before & LETTER) !== 0) {
      const after = i < last ? table[bytes[i + 1]!]! : 0;
      if ((after & LETTER) !== 0) odd += 1;
    }
  }
  return odd;
}

/**
 * Bytes that are not UTF-8: Windows-1252 or the old Mac encoding, whichever
 * reads with fewer odd bytes ({@link oddBytes}); a tie goes to Windows-1252.
 */
function decodeLegacy(bytes: Uint8Array): string {
  legacyTables ??= { windows: classTable("windows-1252"), mac: classTable("macintosh") };
  const { windows, mac } = legacyTables;
  if (windows === undefined) return new TextDecoder("latin1").decode(bytes);
  if (mac === undefined) return new TextDecoder("windows-1252").decode(bytes);
  const label = oddBytes(bytes, mac) < oddBytes(bytes, windows) ? "macintosh" : "windows-1252";
  return new TextDecoder(label).decode(bytes);
}

// --- CSV --------------------------------------------------------------------

export function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

export interface CsvOptions {
  /** The field separator (default a comma). */
  separator?: string;
  /** Whether a carriage return alone ends a row (classic Mac files). */
  loneCr?: boolean;
}

/**
 * Parse CSV into rows of fields, honouring quoted fields (which may contain
 * the separator, quotes as `""`, and newlines). Tolerant: a trailing newline
 * yields no empty final row.
 */
export function parseCsv(content: string, options: CsvOptions = {}): string[][] {
  const separator = options.separator ?? ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let started = false;
  const pushField = (): void => {
    row.push(field);
    field = "";
  };
  const pushRow = (): void => {
    pushField();
    rows.push(row);
    row = [];
    started = false;
  };
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i]!;
    started = true;
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === separator) {
      pushField();
    } else if (ch === "\n") {
      pushRow();
    } else if (ch === "\r") {
      if (options.loneCr === true && content[i + 1] !== "\n") pushRow();
    } else {
      field += ch;
    }
  }
  if (started || field.length > 0 || row.length > 0) {
    pushRow();
  }
  return rows;
}

/**
 * Exportify's column names (lower-cased) for each field, in preference order.
 * Its header has changed over the years ("Artist Name" became "Artist Name(s)"),
 * so columns are found by name, never by position.
 */
export const SPOTIFY_COLUMNS = {
  title: ["track name"],
  artists: ["artist name(s)", "artist name", "artist names"],
  album: ["album name"],
  isrc: ["isrc"],
} as const;

/** The first CSV row, trimmed and lower-cased, without a leading byte-order mark. */
function csvHeader(content: string): string[] {
  const firstLine = stripBom(content).split(/\r?\n/, 1)[0] ?? "";
  return (parseCsv(firstLine)[0] ?? []).map((h) => h.trim().toLowerCase());
}

/** Whether `content` is a CSV with Exportify's header (a track name and artist column). */
export function isSpotifyExport(content: string): boolean {
  const header = csvHeader(content);
  return (
    header.includes("track name") &&
    SPOTIFY_COLUMNS.artists.some((column) => header.includes(column))
  );
}

// --- Lines ------------------------------------------------------------------

/** The next non-empty line of `text` from `from` (CR, LF or CRLF end a line). */
function nextLine(text: string, from: number): { line: string; next: number } | undefined {
  let pos = from;
  while (pos < text.length) {
    let end = pos;
    while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end += 1;
    const line = text.slice(pos, end);
    pos = end + (text[end] === "\r" && text[end + 1] === "\n" ? 2 : 1);
    if (line.trim().length > 0) return { line, next: pos };
  }
  return undefined;
}

/** The comma, or a semicolon when the header has none outside quotes and has one. */
function separatorOf(headerLine: string): string {
  let inQuotes = false;
  let semicolon = false;
  for (const ch of headerLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === ",") return ",";
    else if (!inQuotes && ch === ";") semicolon = true;
  }
  return semicolon ? ";" : ",";
}

function cellsOf(headerLine: string): string[] {
  const separator = separatorOf(headerLine);
  return (parseCsv(headerLine, { separator })[0] ?? []).map((h) => h.trim().toLowerCase());
}

// --- Recognising ------------------------------------------------------------

/**
 * The format this text is, from its content; undefined when it is none the
 * content can tell (the caller then goes by extension). Never `json`, `csv`,
 * `text` or `m3u`.
 */
export function recogniseImport(content: string): ImportFormat | undefined {
  // The start of a file tells what it is: a long file (or a long line) is not read whole.
  const text = stripBom(content).slice(0, RECOGNITION_PREFIX);
  if (isAppleXml(text)) return "apple-xml";
  const first = nextLine(text, 0);
  if (first === undefined) return undefined;
  if (isShazamFirstLine(first.line)) {
    const second = nextLine(text, first.next);
    if (second !== undefined) {
      const header = cellsOf(second.line);
      if (header.includes("title") && header.includes("artist")) return "shazam";
    }
  }
  const header = cellsOf(first.line);
  if (
    header.includes("title") &&
    header.includes("artist") &&
    ["platform", "trackid", "addeddate"].some((name) => header.includes(name))
  ) {
    return "soundiiz";
  }
  if (
    header.includes("track name") &&
    header.includes("artist name") &&
    (header.includes("playlist name") || header.includes("type"))
  ) {
    return "tunemymusic";
  }
  if (isSpotifyExport(text)) return "spotify";
  const columns = first.line.split("\t").map((h) => h.trim().toLowerCase());
  if (columns.length >= 5 && columns.includes("name") && columns.includes("artist")) {
    return "apple-text";
  }
  // An Apple Music text export re-saved by a spreadsheet as a comma or semicolon CSV.
  if (header.includes("name") && header.includes("artist") && APPLE_TEXT_COLUMNS.some((name) => header.includes(name))) {
    return "apple-text";
  }
  return undefined;
}

/** How much of the content recognition looks at. */
const RECOGNITION_PREFIX = 64 * 1024;

/** Columns of Apple Music's text export that no other tool's CSV here has with `name` and `artist`. */
const APPLE_TEXT_COLUMNS = ["composer", "grouping", "track number", "disc number", "date added", "kind"];

/**
 * The format of a file to import: the one given, else what its content is
 * ({@link recogniseImport}), else its extension (`.json`, `.csv`, `.txt`,
 * `.m3u`, `.m3u8`, and `.xml` for an Apple library); undefined when none tells.
 * The command line and the page both choose this way.
 */
export function chooseImportFormat(
  given: ImportFormat | undefined,
  content: string,
  fileName: string | undefined,
): ImportFormat | undefined {
  if (given !== undefined) return given;
  const found = recogniseImport(content);
  if (found !== undefined) return found;
  if (fileName === undefined) return undefined;
  switch (/\.([a-z0-9]+)$/i.exec(fileName.trim())?.[1]?.toLowerCase()) {
    case "json":
      return "json";
    case "csv":
      return "csv";
    case "txt":
    case "text":
      return "text";
    case "m3u":
    case "m3u8":
      return "m3u";
    case "xml":
      return "apple-xml";
    default:
      return undefined;
  }
}

function isShazamFirstLine(line: string): boolean {
  const cells = line.split(/[,;]/);
  return (
    cells[0]!.trim().toLowerCase() === "shazam library" &&
    cells.slice(1).every((cell) => cell.trim().length === 0)
  );
}

function isAppleXml(text: string): boolean {
  return looksLikePlist(text) && text.includes("<key>Tracks</key>");
}

// --- Property lists (Apple Music / iTunes library XML) ----------------------

const TRACK_KEYS = new Set([
  "Name",
  "Artist",
  "Album",
  "Podcast",
  "Movie",
  "TV Show",
  "Music Video",
  "Audiobook",
  "Has Video",
  "Genre",
]);
const PLAYLIST_FLAGS = new Set(["Name", "Master", "Folder", "Distinguished Kind"]);
const TRACK_SHAPE: Shape = { key: (k) => (TRACK_KEYS.has(k) ? LEAF : undefined) };
const ITEM_SHAPE: Shape = { key: (k) => (k === "Track ID" ? LEAF : undefined) };
const PLAYLIST_SHAPE: Shape = {
  key: (k) => (PLAYLIST_FLAGS.has(k) ? LEAF : k === "Playlist Items" ? { item: ITEM_SHAPE } : undefined),
};
const LIBRARY_SHAPE: Shape = {
  key: (k) =>
    k === "Tracks" ? { key: () => TRACK_SHAPE } : k === "Playlists" ? { item: PLAYLIST_SHAPE } : undefined,
};

interface Library {
  songs: ParsedTrack[];
  songById: Map<string, ParsedTrack>;
  /** The user's playlists (not the master library, folders or built-in ones), with unique names ({@link uniqueName}). */
  playlists: Array<{ name: string; items: string[] }>;
  hasMaster: boolean;
}

function readLibrary(content: string): Library {
  const top = readPlist(stripBom(content), LIBRARY_SHAPE);
  const songs: ParsedTrack[] = [];
  const songById = new Map<string, ParsedTrack>();
  const tracks = top.get("Tracks");
  if (tracks instanceof Map) {
    for (const [id, track] of tracks) {
      if (!(track instanceof Map)) continue;
      const song = songOf(track);
      if (song !== undefined) {
        songs.push(song);
        songById.set(id, song);
      }
    }
  }
  const playlists: Library["playlists"] = [];
  const taken = new Set<string>();
  let hasMaster = false;
  const raw = top.get("Playlists");
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!(entry instanceof Map)) continue;
      if (entry.get("Master") === true) hasMaster = true;
      if (entry.get("Master") === true || entry.get("Folder") === true) continue;
      if (entry.has("Distinguished Kind")) continue;
      const given = entry.get("Name");
      const name = uniqueName(typeof given === "string" ? given : "", taken);
      const items: string[] = [];
      const rawItems = entry.get("Playlist Items");
      if (Array.isArray(rawItems)) {
        for (const item of rawItems) {
          const id = item instanceof Map ? item.get("Track ID") : undefined;
          if (typeof id === "string") items.push(id.trim());
        }
      }
      playlists.push({ name, items });
    }
  }
  return { songs, songById, playlists, hasMaster };
}

/** A track dictionary as a song; undefined for a podcast, film, programme, memo or book. */
function songOf(track: Map<string, Value>): ParsedTrack | undefined {
  for (const flag of ["Podcast", "Movie", "TV Show", "Music Video", "Audiobook", "Has Video"]) {
    if (track.get(flag) === true) return undefined;
  }
  if (track.get("Genre") === "Voice Memo") return undefined;
  const song: ParsedTrack = {};
  for (const [key, field] of [["Name", "title"], ["Artist", "artist"], ["Album", "album"]] as const) {
    const value = track.get(key);
    if (typeof value === "string" && value.trim().length > 0) song[field] = value.trim();
  }
  return song.title === undefined && song.artist === undefined ? undefined : song;
}

// --- Tables -----------------------------------------------------------------

type Aliases = Record<string, readonly string[]>;
type Cells = Record<string, string | undefined>;

const TITLES = ["title", "track name", "track", "song"] as const;
const ARTISTS = ["artist", "artist name", "artists"] as const;
const ALBUMS = ["album", "album name"] as const;
const ISRCS = ["isrc"] as const;

/**
 * The rows under a header, as cells found by column name (case and surrounding
 * spaces ignored; the first alias present wins). A row with neither a title
 * nor an artist is skipped.
 */
function readTable(rows: string[][], aliases: Aliases): Cells[] {
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const columns: Array<[string, number]> = Object.entries(aliases).map(([key, names]) => [
    key,
    names.map((name) => header.indexOf(name)).find((index) => index !== -1) ?? -1,
  ]);
  const out: Cells[] = [];
  for (const row of rows.slice(1)) {
    const cells: Cells = {};
    for (const [key, index] of columns) {
      const value = index === -1 ? undefined : row[index]?.trim();
      cells[key] = value !== undefined && value.length > 0 ? value : undefined;
    }
    if (cells["title"] === undefined && cells["artist"] === undefined) continue;
    out.push(cells);
  }
  return out;
}

function trackOf(cells: Cells): ParsedTrack {
  const track: ParsedTrack = {};
  if (cells["title"] !== undefined) track.title = cells["title"];
  if (cells["artist"] !== undefined) track.artist = cells["artist"];
  if (cells["album"] !== undefined) track.album = cells["album"];
  if (cells["isrc"] !== undefined) track.isrc = cells["isrc"];
  return track;
}

/** The rows of a CSV-like file: the Shazam title line dropped, the separator found. */
function csvTable(content: string, shazam: boolean): string[][] {
  const text = stripBom(content);
  let from = 0;
  if (shazam) {
    const first = nextLine(text, 0);
    if (first !== undefined && isShazamFirstLine(first.line)) from = first.next;
  }
  const header = nextLine(text, from);
  if (header === undefined) return [];
  const body = text.slice(from);
  const rows = parseCsv(body, { separator: separatorOf(header.line), loneCr: true });
  while (rows.length > 0 && rows[0]!.every((cell) => cell.trim().length === 0)) rows.shift();
  return rows;
}

/** The rows of an Apple Music text export: tab-separated and never quoted, or re-saved as a CSV. */
function appleTextTable(content: string): string[][] {
  const header = nextLine(stripBom(content), 0);
  if (header !== undefined && !header.line.includes("\t")) return csvTable(content, false);
  return stripBom(content)
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => line.split("\t"));
}

interface TableRow {
  track: ParsedTrack;
  /** The playlist a TuneMyMusic row is in, and its Type (which names a group with no playlist name). */
  list?: string;
  type?: string;
  key?: string;
}

function tableRows(content: string, format: Exclude<ForeignFormat, "apple-xml">): TableRow[] {
  switch (format) {
    case "apple-text":
      return readTable(appleTextTable(content), {
        title: ["name", ...TITLES],
        artist: ARTISTS,
        album: ALBUMS,
        isrc: ISRCS,
      }).map((cells) => ({ track: trackOf(cells) }));
    case "shazam":
      return readTable(csvTable(content, true), {
        title: TITLES,
        artist: ARTISTS,
        album: ALBUMS,
        isrc: ISRCS,
        trackKey: ["trackkey", "track key"],
      }).map((cells) => ({
        track: trackOf(cells),
        ...(cells["trackKey"] !== undefined && { key: cells["trackKey"] }),
      }));
    case "tunemymusic":
      return readTable(csvTable(content, false), {
        title: TITLES,
        artist: ARTISTS,
        album: ALBUMS,
        isrc: ISRCS,
        playlist: ["playlist name"],
        type: ["type"],
      }).map((cells) => ({
        track: trackOf(cells),
        ...(cells["playlist"] !== undefined && { list: cells["playlist"] }),
        ...(cells["type"] !== undefined && { type: cells["type"] }),
      }));
    case "soundiiz":
      return readTable(csvTable(content, false), {
        title: TITLES,
        artist: ARTISTS,
        album: ALBUMS,
        isrc: ISRCS,
      }).map((cells) => ({ track: trackOf(cells) }));
  }
}

const lower = (value: string | undefined): string => (value ?? "").trim().toLowerCase();
const isrcKey = (value: string | undefined): string => lower(value).replace(/-/g, "");

/**
 * Each song once, at its first place. Two rows are the same song when both
 * carry an ISRC and the ISRCs are equal (case and hyphens ignored), or when
 * one lacks an ISRC and title and artist are equal (case and surrounding
 * spaces ignored); rows with different ISRCs never are. A Shazam TrackKey,
 * when there is one, decides alone.
 */
function withoutRepeats(rows: TableRow[]): TableRow[] {
  const keys = new Set<string>();
  const isrcs = new Set<string>();
  const names = new Map<string, { withoutIsrc: boolean }>();
  const out: TableRow[] = [];
  for (const row of rows) {
    const { track } = row;
    const isrc = isrcKey(track.isrc);
    const name = `${lower(track.title)}\u0000${lower(track.artist)}`;
    const earlier = names.get(name);
    const seen =
      row.key !== undefined
        ? keys.has(row.key)
        : isrc.length > 0
          ? isrcs.has(isrc) || earlier?.withoutIsrc === true
          : earlier !== undefined;
    if (seen) continue;
    if (row.key !== undefined) keys.add(row.key);
    if (isrc.length > 0) isrcs.add(isrc);
    if (earlier === undefined) names.set(name, { withoutIsrc: isrc.length === 0 });
    else if (isrc.length === 0) earlier.withoutIsrc = true;
    out.push(row);
  }
  return out;
}

// --- Lists ------------------------------------------------------------------

export interface ImportList {
  name: string;
  count: number;
}

/** A file read once: its lists, and its songs (all, or those of one list). */
export interface OpenedImport {
  /**
   * The lists in the file's order, each with a name of its own (new objects on
   * each read): a list with no name is called by its TuneMyMusic Type, else
   * `(unnamed)`, made unique as {@link uniqueName} does.
   */
  readonly lists: ImportList[];
  /** How many songs `songs()` (no list) gives. */
  readonly all: number;
  /** Whether the file is a whole Apple library (it has the master library), so "all" is the library. */
  readonly library: boolean;
  /**
   * The songs of one of `lists` (its exact name, else ignoring case), or, with
   * no list, every song of the file, each once. Every call hands out new
   * arrays and tracks.
   */
  songs(list?: string): ParsedTrack[];
}

/** The name a list is shown and chosen by: its own (or `(unnamed)`), with " (2)", " (3)"... when taken. */
function uniqueName(given: string, taken: Set<string>): string {
  const base = given.trim().length > 0 ? given : "(unnamed)";
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base} (${n})`;
  taken.add(name);
  return name;
}

/**
 * Whether a file's lists are a real choice: two or more, or one whose songs
 * are not exactly what reading everything gives (a library with one playlist).
 */
export function hasListChoice(lists: readonly ImportList[], all: number): boolean {
  return lists.length >= 2 || (lists.length === 1 && lists[0]!.count !== all);
}

function noSongs(format: ForeignFormat): Error {
  return new Error(`No songs could be read from this ${IMPORT_FORMAT_LABELS[format]} file.`);
}

function indexOfList(names: string[], wanted: string): number {
  let at = names.indexOf(wanted);
  if (at === -1) at = names.findIndex((name) => name.toLowerCase() === wanted.toLowerCase());
  if (at === -1) {
    const shown = names.length === 0 ? "(none)" : names.join(", ");
    throw new Error(`No list called "${wanted}" in this file; it has: ${shown}.`);
  }
  return at;
}

const copyLists = (lists: ImportList[]): ImportList[] => lists.map((list) => ({ ...list }));
const copies = (tracks: ParsedTrack[]): ParsedTrack[] => tracks.map((track) => ({ ...track }));

/**
 * Read a file of one of the formats above once. It holds its result only as
 * long as the caller holds the returned object.
 *
 * @throws {Error} when the file is not of that format, or (for a table) no row
 *   could be read.
 */
export function openForeign(content: string, format: ForeignFormat): OpenedImport {
  const finish = (tracks: ParsedTrack[]): ParsedTrack[] => {
    if (tracks.length === 0) throw noSongs(format);
    return copies(tracks);
  };
  if (format === "apple-xml") {
    const library = readLibrary(content);
    const lists = library.playlists.map((playlist) => ({
      name: playlist.name,
      count: playlist.items.filter((id) => library.songById.has(id)).length,
    }));
    const songsOf = (items: string[]): ParsedTrack[] =>
      items.flatMap((id) => library.songById.get(id) ?? []);
    // A file with a master library is a whole library; one without it and
    // with a single playlist is that playlist's export.
    const everything =
      !library.hasMaster && library.playlists.length === 1 ? songsOf(library.playlists[0]!.items) : library.songs;
    return {
      get lists() {
        return copyLists(lists);
      },
      all: everything.length,
      library: library.hasMaster,
      songs(list) {
        if (list !== undefined) {
          const chosen = library.playlists[indexOfList(lists.map((l) => l.name), list)]!;
          return finish(songsOf(chosen.items));
        }
        return finish(everything);
      },
    };
  }
  const rows = tableRows(content, format);
  if (format === "tunemymusic") {
    // Rows are grouped by playlist name; rows with none, by their Type.
    const groups = new Map<string, { list: ImportList; rows: TableRow[] }>();
    const taken = new Set<string>();
    for (const row of rows) {
      const key = row.list !== undefined ? `list:${row.list}` : `type:${row.type ?? ""}`;
      let group = groups.get(key);
      if (group === undefined) {
        group = { list: { name: uniqueName(row.list ?? row.type ?? "", taken), count: 0 }, rows: [] };
        groups.set(key, group);
      }
      group.list.count += 1;
      group.rows.push(row);
    }
    if (groups.size === 0) throw noSongs(format);
    const ordered = [...groups.values()];
    const lists = ordered.map((group) => group.list);
    const everything = withoutRepeats(rows).map((row) => row.track);
    return {
      get lists() {
        return copyLists(lists);
      },
      all: everything.length,
      library: false,
      songs(list) {
        if (list === undefined) return finish(everything);
        const chosen = ordered[indexOfList(lists.map((l) => l.name), list)]!;
        return finish(chosen.rows.map((row) => row.track));
      },
    };
  }
  const kept = format === "shazam" ? withoutRepeats(rows) : rows;
  if (kept.length === 0) throw noSongs(format);
  const lists = [{ name: uniqueName("", new Set()), count: kept.length }];
  return {
    get lists() {
      return copyLists(lists);
    },
    all: kept.length,
    library: false,
    songs(list) {
      if (list !== undefined) indexOfList([lists[0]!.name], list);
      return finish(kept.map((row) => row.track));
    },
  };
}

/** The lists a file holds, in its order; one entry for a file that is one list. */
export function listsIn(content: string, format: ForeignFormat): ImportList[] {
  return openForeign(content, format).lists;
}

/**
 * The songs of a file in one of the formats above. `list` names one of the
 * lists {@link listsIn} gives; without it every song is read, each once.
 *
 * @throws {Error} when the file is not of that format, `list` is not one of
 *   its lists, or no row could be read.
 */
export function parseForeign(
  content: string,
  format: ForeignFormat,
  options: { list?: string } = {},
): ParsedTrack[] {
  return openForeign(content, format).songs(options.list);
}

const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

/**
 * The lines the command line prints before its plan: what the file was read
 * as and, when its lists are a real choice ({@link hasListChoice}) and none
 * was chosen, which lists and how many songs everything was.
 */
export function describeRead(
  format: ImportFormat,
  opened: { lists: ImportList[]; all: number } | undefined,
  chosen: string | undefined,
): string[] {
  const lines = [`Read as: ${IMPORT_FORMAT_LABELS[format]}`];
  if (opened !== undefined && chosen === undefined && hasListChoice(opened.lists, opened.all)) {
    const { lists } = opened;
    const names = lists.slice(0, 3).map((list) => list.name);
    lines.push(
      `It holds ${counted(lists.length, "list")} (${names.join(", ")}${lists.length > 3 ? "..." : ""}); ` +
        `everything in it was read: ${counted(opened.all, "song")}. Use --list "<name>" for one.`,
    );
  }
  return lines;
}

/**
 * A file of one of the formats above as the command line reads it, opened
 * once: its songs (all, or the list named) and the lines saying what was read.
 *
 * @throws {Error} for albums or artists ({@link foreignKindRefusal}), for a
 *   list named in a file whose lists are no choice, and as {@link openForeign}.
 */
export function readForCommandLine(
  content: string,
  format: ForeignFormat,
  kind: CollectionKind,
  list: string | undefined,
): { songs: ParsedTrack[]; lines: string[] } {
  const refusal = foreignKindRefusal(format, kind);
  if (refusal !== undefined) throw new Error(refusal);
  const opened = openForeign(content, format);
  if (list !== undefined && !hasListChoice(opened.lists, opened.all)) {
    throw new Error("This file holds one list; --list is for a file that holds several.");
  }
  return { songs: opened.songs(list), lines: describeRead(format, opened, list) };
}
