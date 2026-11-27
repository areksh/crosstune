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

import type { ImportFormat, ParsedTrack } from "./import-export.js";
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

// --- Bytes to text ----------------------------------------------------------

/**
 * Bytes to text: UTF-8 (with or without a mark), UTF-16 either order (by its
 * mark, or by its zero bytes), else the old Mac encoding when the bytes are
 * not valid UTF-8. The result never starts with a byte-order mark.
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
        text = decodeLegacy(bytes);
      }
    }
  }
  return stripBom(text);
}

/** Characters a legacy text may sensibly hold beyond letters: typographic dashes, quotes, ellipsis, bullet. */
const TYPOGRAPHIC = new Set("\u2013\u2014\u2018\u2019\u201c\u201d\u2026\u2022");

/** How many characters beyond ASCII are neither letters nor typographic punctuation. */
function oddCharacters(text: string): number {
  let odd = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) >= 0x80 && !/\p{L}/u.test(ch) && !TYPOGRAPHIC.has(ch)) odd += 1;
  }
  return odd;
}

/**
 * Bytes that are not valid UTF-8: Windows-1252 or the old Mac encoding. The
 * one whose text has fewer odd symbols wins; a tie goes to where the high bytes
 * fall (0xC0-0xFF is mostly Windows letters, 0x80-0x9F mostly Mac ones), and a
 * tie again to the Mac encoding.
 */
function decodeLegacy(bytes: Uint8Array): string {
  let win: string;
  let mac: string;
  try {
    win = new TextDecoder("windows-1252").decode(bytes);
    mac = new TextDecoder("macintosh").decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
  const byOdd = oddCharacters(win) - oddCharacters(mac);
  if (byOdd !== 0) return byOdd < 0 ? win : mac;
  let low = 0;
  let upper = 0;
  for (const byte of bytes) {
    if (byte >= 0xc0) upper += 1;
    else if (byte >= 0x80 && byte <= 0x9f) low += 1;
  }
  return upper > low ? win : mac;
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
  const text = stripBom(content);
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
  return undefined;
}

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
  /** The user's playlists (not the master library, folders or built-in ones), with unique names. */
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
      const base = typeof given === "string" ? given : "";
      let name = base;
      for (let n = 2; taken.has(name); n += 1) name = `${base} (${n})`;
      taken.add(name);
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

/** The rows of an Apple Music text export: tab-separated, never quoted. */
function tabTable(content: string): string[][] {
  return stripBom(content)
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => line.split("\t"));
}

interface TableRow {
  track: ParsedTrack;
  list: string;
  key?: string;
}

function tableRows(content: string, format: Exclude<ForeignFormat, "apple-xml">): TableRow[] {
  switch (format) {
    case "apple-text":
      return readTable(tabTable(content), {
        title: ["name", ...TITLES],
        artist: ARTISTS,
        album: ALBUMS,
        isrc: ISRCS,
      }).map((cells) => ({ track: trackOf(cells), list: "" }));
    case "shazam":
      return readTable(csvTable(content, true), {
        title: TITLES,
        artist: ARTISTS,
        album: ALBUMS,
        isrc: ISRCS,
        trackKey: ["trackkey", "track key"],
      }).map((cells) => ({
        track: trackOf(cells),
        list: "",
        ...(cells["trackKey"] !== undefined && { key: cells["trackKey"] }),
      }));
    case "tunemymusic":
      return readTable(csvTable(content, false), {
        title: TITLES,
        artist: ARTISTS,
        album: ALBUMS,
        isrc: ISRCS,
        playlist: ["playlist name"],
      }).map((cells) => ({ track: trackOf(cells), list: cells["playlist"] ?? "" }));
    case "soundiiz":
      return readTable(csvTable(content, false), {
        title: TITLES,
        artist: ARTISTS,
        album: ALBUMS,
        isrc: ISRCS,
      }).map((cells) => ({ track: trackOf(cells), list: "" }));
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
  /** The lists in the file's order, each with a name of its own (new objects on each read). */
  readonly lists: ImportList[];
  /**
   * The songs of one of `lists` (its exact name, else ignoring case), or, with
   * no list, every song of the file, each once. Every call hands out new
   * arrays and tracks.
   */
  songs(list?: string): ParsedTrack[];
}

function noSongs(format: ForeignFormat): Error {
  return new Error(`No songs could be read from this ${IMPORT_FORMAT_LABELS[format]} file.`);
}

function indexOfList(names: string[], wanted: string): number {
  let at = names.indexOf(wanted);
  if (at === -1) at = names.findIndex((name) => name.toLowerCase() === wanted.toLowerCase());
  if (at === -1) {
    const shown = names.length === 0 ? "(none)" : names.map((n) => (n === "" ? "(unnamed)" : n)).join(", ");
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
    return {
      get lists() {
        return copyLists(lists);
      },
      songs(list) {
        if (list !== undefined) {
          const chosen = library.playlists[indexOfList(lists.map((l) => l.name), list)]!;
          return finish(songsOf(chosen.items));
        }
        // A file with a master library is a whole library; one without it and
        // with a single playlist is that playlist's export.
        if (!library.hasMaster && library.playlists.length === 1) {
          return finish(songsOf(library.playlists[0]!.items));
        }
        return finish(library.songs);
      },
    };
  }
  const rows = tableRows(content, format);
  if (format === "tunemymusic") {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.list, (counts.get(row.list) ?? 0) + 1);
    if (counts.size === 0) throw noSongs(format);
    const lists = [...counts].map(([name, count]) => ({ name, count }));
    return {
      get lists() {
        return copyLists(lists);
      },
      songs(list) {
        if (list === undefined) return finish(withoutRepeats(rows).map((row) => row.track));
        const wanted = lists[indexOfList(lists.map((l) => l.name), list)]!.name;
        return finish(rows.filter((row) => row.list === wanted).map((row) => row.track));
      },
    };
  }
  const kept = format === "shazam" ? withoutRepeats(rows) : rows;
  if (kept.length === 0) throw noSongs(format);
  const lists = [{ name: "", count: kept.length }];
  return {
    get lists() {
      return copyLists(lists);
    },
    songs(list) {
      if (list !== undefined) indexOfList([""], list);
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

/**
 * The lines the command line prints before its plan: what the file was read
 * as and, when it holds several lists and none was chosen, which.
 */
export function describeRead(
  format: ImportFormat,
  lists: ImportList[] | undefined,
  chosen: string | undefined,
): string[] {
  const lines = [`Read as: ${IMPORT_FORMAT_LABELS[format]}`];
  if (lists !== undefined && lists.length > 1 && chosen === undefined) {
    const names = lists.slice(0, 3).map((list) => (list.name === "" ? "(unnamed)" : list.name));
    lines.push(
      `It holds ${lists.length} lists (${names.join(", ")}${lists.length > 3 ? "..." : ""}); everything in it was read. Use --list "<name>" for one.`,
    );
  }
  return lines;
}
