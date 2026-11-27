/**
 * What the Import page decides, DOM-free: the format choices and what the
 * content is read as, how the file's lists are offered, what an edit of the
 * box leaves held, and what is sent (or why nothing is) -- a large library file
 * reduced to its songs.
 */

import {
  IMPORT_FORMATS,
  effectiveImportFormat,
  type CollectionKind,
  type ImportFormat,
  type ParsedTrack,
} from "../features/import-export.js";
import {
  FOREIGN_FORMATS,
  IMPORT_FORMAT_LABELS,
  chooseImportFormat,
  foreignKindRefusal,
  hasListChoice,
  type ImportList,
  type OpenedImport,
} from "../features/import-formats.js";

export interface Option {
  value: string;
  label: string;
}

/** The select's value for "work it out from the file". */
export const AUTO_FORMAT = "auto";

/**
 * The most a request may be, as sent (JSON-encoded). The server takes 32 MiB
 * (`MAX_BODY_BYTES` in `server/http.ts`, which the page cannot import; a test
 * keeps the two in step); a mebibyte is kept in hand.
 */
export const UPLOAD_LIMIT = 31 * 1024 * 1024;

/** A file (or a paste) this large is not put in the text box. */
export const SHOWN_LIMIT = 1024 * 1024;

/** The format select's options: "Detect from file", then every import format. */
export function formatOptions(): Option[] {
  return [
    { value: AUTO_FORMAT, label: "Detect from file" },
    ...IMPORT_FORMATS.map((value) => ({ value, label: IMPORT_FORMAT_LABELS[value] })),
  ];
}

const isFormat = (value: string): value is ImportFormat => (IMPORT_FORMATS as readonly string[]).includes(value);

/**
 * The format to read as: the select's choice, else by content, else by the
 * file's extension -- and a CSV or text in a tool's own shape as that tool's
 * (`effectiveImportFormat`), as the server reads it.
 */
export function chosenFormat(
  selected: string,
  content: string,
  fileName: string | undefined,
): ImportFormat | undefined {
  const chosen = chooseImportFormat(isFormat(selected) ? selected : undefined, content, fileName);
  return chosen === undefined ? undefined : effectiveImportFormat(content, chosen);
}

/** The line under the format select: its words, and whether it is an error. */
export interface RecognisedLine {
  text: string;
  error: boolean;
}

/**
 * What the content is read as, and the line saying so: shown for a chosen
 * file while detecting, and whenever a chosen CSV or text is read as a tool's
 * format; no line for pasted text being detected.
 */
export function recognition(
  selected: string,
  content: string,
  fileName: string | undefined,
): { format: ImportFormat | undefined; line: RecognisedLine | undefined } {
  const format = content.trim().length === 0 ? undefined : chosenFormat(selected, content, fileName);
  if (selected !== AUTO_FORMAT) {
    return {
      format,
      line:
        format !== undefined && format !== selected
          ? { text: `Read as ${IMPORT_FORMAT_LABELS[format]}: the file has that tool's columns.`, error: false }
          : undefined,
    };
  }
  if (fileName === undefined) return { format, line: undefined };
  return {
    format,
    line:
      format === undefined
        ? { text: "Choose a format, or a file with a known extension.", error: true }
        : { text: recognisedLine(format), error: false },
  };
}

const songs = (n: number): string => `${n} ${n === 1 ? "song" : "songs"}`;

/**
 * The "Which list" choices: what reading everything gives first (the whole
 * library, for an Apple library), with its value the empty string; then each
 * list by its name, with its count. None when the lists are no choice
 * (`hasListChoice`).
 */
export function listOptions(
  lists: ImportList[],
  all: number,
  format: ImportFormat,
  library: boolean,
): Option[] {
  if (!hasListChoice(lists, all)) return [];
  const first = format === "apple-xml" && library ? `The whole library (${songs(all)})` : `All of them (${songs(all)})`;
  return [
    { value: "", label: first },
    ...lists.map((list) => ({ value: list.name, label: `${list.name} (${list.count})` })),
  ];
}

/** The line shown while a chosen file is read. */
export function readingLine(fileName: string): string {
  return `Reading ${fileName}...`;
}

/** How many bytes `text` is in UTF-8. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * What the page holds after the text box is edited: the chosen file's name
 * stays (its extension still helps choose the format), what was held aside is
 * dropped -- unless the box now holds more than {@link SHOWN_LIMIT}, which is
 * then held aside in its place, with a note to show in the box.
 */
export function afterEdit(
  box: string,
  fileName: string | undefined,
): { fileName: string | undefined; large: string | undefined; note: string | undefined } {
  const bytes = utf8Length(box);
  return bytes > SHOWN_LIMIT
    ? { fileName, large: box, note: largeFileNote("Pasted text", bytes) }
    : { fileName, large: undefined, note: undefined };
}

/** The body of `POST /api/import/resolve`. */
export interface ImportRequest {
  format: ImportFormat;
  content: string;
  kind: CollectionKind;
  list?: string;
}

/**
 * What to send to resolve an import, or why nothing is sent: a file of another
 * tool is refused for albums and artists (before it is read); a library XML is
 * sent as its songs (all of them, or the chosen list's) in crosstune's JSON; a
 * request larger than `limit` once JSON-encoded is refused (for a whole
 * library that has lists, asking for one).
 *
 * @param input.format what the content is read as ({@link chosenFormat}).
 * @param input.list the "Which list" value; the empty string for all.
 * @param input.open opens the content as a file of that format (read only for a library XML).
 */
export function requestFor(input: {
  format: ImportFormat;
  kind: CollectionKind;
  content: string;
  list: string;
  open: () => OpenedImport;
  limit?: number;
}): { error: string } | { request: ImportRequest } {
  const { format, kind, content, list } = input;
  const refusal = foreignKindRefusal(format, kind);
  if (refusal !== undefined) return { error: refusal };
  let request: ImportRequest;
  let manyLists = false;
  if (format === "apple-xml") {
    // A library file is mostly data Import does not use: only its songs are sent.
    let songs: ParsedTrack[];
    try {
      const file = input.open();
      manyLists = list === "" && hasListChoice(file.lists, file.all);
      songs = file.songs(list === "" ? undefined : list);
    } catch (error) {
      return { error: (error as Error).message };
    }
    request = { format: "json", content: asCollectionJson(songs), kind };
  } else {
    const foreign = (FOREIGN_FORMATS as readonly string[]).includes(format);
    request = { format, content, kind, ...(foreign && list !== "" && { list }) };
  }
  const limit = input.limit ?? UPLOAD_LIMIT;
  // A file too large as it is is told by its own size; else by what the request would be.
  const tooMuch =
    (format === "apple-xml" ? undefined : tooLarge(utf8Length(content), limit)) ??
    tooLarge(utf8Length(JSON.stringify(request)), limit, "request");
  if (tooMuch !== undefined) return { error: manyLists ? `${tooMuch} Choose one list.` : tooMuch };
  return { request };
}

function sizeOf(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${bytes} B`;
}

/**
 * What to tell the person when more than can be sent was measured; undefined
 * when it can be. `measured` says whether `bytes` is the file as it is, or the
 * request that would carry it (a library's songs, or a file grown by escaping).
 */
export function tooLarge(bytes: number, limit: number, measured: "file" | "request" = "file"): string | undefined {
  if (bytes <= limit) return undefined;
  const what = measured === "file" ? `This file is ${sizeOf(bytes)}` : `This would send ${sizeOf(bytes)}`;
  return `${what}; the most that can be sent is ${sizeOf(limit)}.`;
}

/** The line in the text box in place of a file too large to show there. */
export function largeFileNote(name: string, bytes: number): string {
  return `${name}, ${sizeOf(bytes)}: too large to show here; it will be read as chosen below.`;
}

/** The line under the format select after a file is chosen. */
export function recognisedLine(format: ImportFormat): string {
  return format === "json" || format === "csv" || format === "text" || format === "m3u"
    ? `Read as ${IMPORT_FORMAT_LABELS[format]}.`
    : `Recognised as ${IMPORT_FORMAT_LABELS[format]}.`;
}

/** Songs in crosstune's own JSON form for a track collection, as `json` import reads them. */
export function asCollectionJson(songs: ParsedTrack[]): string {
  return JSON.stringify({
    tracks: songs.map((song) => ({
      ...(song.id !== undefined && { id: song.id }),
      ...(song.title !== undefined && { title: song.title }),
      ...(song.artist !== undefined && { artist: song.artist }),
      ...(song.album !== undefined && { album: song.album }),
      ...(song.isrc !== undefined && { isrc: song.isrc }),
    })),
  });
}
