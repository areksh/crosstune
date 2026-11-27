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
        text = decodeMac(bytes);
      }
    }
  }
  return stripBom(text);
}

function decodeMac(bytes: Uint8Array): string {
  try {
    return new TextDecoder("macintosh").decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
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
  playlists: Array<{ name: string; items: string[] }>;
}

let lastLibrary: { content: string; library: Library } | undefined;

function readLibrary(content: string): Library {
  if (lastLibrary?.content === content) return lastLibrary.library;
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
  const raw = top.get("Playlists");
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!(entry instanceof Map)) continue;
      if (entry.get("Master") === true || entry.get("Folder") === true) continue;
      if (entry.has("Distinguished Kind")) continue;
      const name = entry.get("Name");
      const items: string[] = [];
      const rawItems = entry.get("Playlist Items");
      if (Array.isArray(rawItems)) {
        for (const item of rawItems) {
          const id = item instanceof Map ? item.get("Track ID") : undefined;
          if (typeof id === "string") items.push(id.trim());
        }
      }
      playlists.push({ name: typeof name === "string" ? name : "", items });
    }
  }
  const library = { songs, songById, playlists };
  lastLibrary = { content, library };
  return library;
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

function libraryLists(content: string): ImportList[] {
  const library = readLibrary(content);
  return library.playlists.map((playlist) => ({
    name: playlist.name,
    count: playlist.items.filter((id) => library.songById.has(id)).length,
  }));
}

function parseLibrary(content: string, list: string | undefined): ParsedTrack[] {
  const library = readLibrary(content);
  const lists = library.playlists;
  const chosen =
    list !== undefined
      ? lists[indexOfList(libraryLists(content).map((l) => l.name), list)]
      : lists.length === 1
        ? lists[0]
        : undefined;
  if (chosen === undefined) return library.songs;
  const out: ParsedTrack[] = [];
  for (const id of chosen.items) {
    const song = library.songById.get(id);
    if (song !== undefined) out.push({ ...song });
  }
  return out;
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
    if (first !== undefined) from = first.next;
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

/** Each song once, at its first place: by key when it has one, by ISRC, or by title and artist. */
function withoutRepeats(rows: TableRow[]): TableRow[] {
  const keys = new Set<string>();
  const isrcs = new Set<string>();
  const names = new Set<string>();
  const out: TableRow[] = [];
  for (const row of rows) {
    const { track } = row;
    const isrc = lower(track.isrc);
    const name = `${lower(track.title)}\u0000${lower(track.artist)}`;
    const seen =
      row.key !== undefined
        ? keys.has(row.key)
        : (isrc.length > 0 && isrcs.has(isrc)) || names.has(name);
    if (seen) continue;
    if (row.key !== undefined) keys.add(row.key);
    if (isrc.length > 0) isrcs.add(isrc);
    names.add(name);
    out.push(row);
  }
  return out;
}

// --- Lists ------------------------------------------------------------------

export interface ImportList {
  name: string;
  count: number;
}

function label(format: ForeignFormat): string {
  return IMPORT_FORMAT_LABELS[format];
}

/** The lists a file holds, in its order; one entry for a file that is one list. */
export function listsIn(content: string, format: ForeignFormat): ImportList[] {
  if (format === "apple-xml") return libraryLists(content);
  const rows = tableRows(content, format);
  if (format === "tunemymusic") {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.list, (counts.get(row.list) ?? 0) + 1);
    if (counts.size === 0) throw noSongs(format);
    return [...counts].map(([name, count]) => ({ name, count }));
  }
  const kept = format === "shazam" ? withoutRepeats(rows) : rows;
  if (kept.length === 0) throw noSongs(format);
  return [{ name: "", count: kept.length }];
}

function noSongs(format: ForeignFormat): Error {
  return new Error(`No songs could be read from this ${label(format)} file.`);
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
  const { list } = options;
  let tracks: ParsedTrack[];
  if (format === "apple-xml") {
    tracks = parseLibrary(content, list);
  } else {
    let rows = tableRows(content, format);
    if (list !== undefined) {
      const names = listsIn(content, format).map((l) => l.name);
      const wanted = names[indexOfList(names, list)]!;
      rows = rows.filter((row) => row.list === wanted);
    }
    if (format === "shazam" || format === "tunemymusic") rows = withoutRepeats(rows);
    tracks = rows.map((row) => row.track);
  }
  if (tracks.length === 0) throw noSongs(format);
  return tracks;
}
