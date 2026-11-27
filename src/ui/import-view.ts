/**
 * What the Import page decides, DOM-free: the format choices, how the file's
 * lists are offered, whether a file can be sent, and the reduced form in which
 * a large library file is sent.
 */

import { IMPORT_FORMATS, type ImportFormat, type ParsedTrack } from "../features/import-export.js";
import { IMPORT_FORMAT_LABELS, chooseImportFormat, type ImportList } from "../features/import-formats.js";

export interface Option {
  value: string;
  label: string;
}

/** The select's value for "work it out from the file". */
export const AUTO_FORMAT = "auto";

/**
 * The most a file may be to be sent. The server takes 32 MiB of request
 * (`MAX_BODY_BYTES` in `server/http.ts`, which the page cannot import; a test
 * keeps the two in step), less a mebibyte for the JSON around the content.
 */
export const UPLOAD_LIMIT = 31 * 1024 * 1024;

/** A file this large is not put in the text box. */
export const SHOWN_LIMIT = 1024 * 1024;

/** The format select's options: "Detect from file", then every import format. */
export function formatOptions(): Option[] {
  return [
    { value: AUTO_FORMAT, label: "Detect from file" },
    ...IMPORT_FORMATS.map((value) => ({ value, label: IMPORT_FORMAT_LABELS[value] })),
  ];
}

const isFormat = (value: string): value is ImportFormat => (IMPORT_FORMATS as readonly string[]).includes(value);

/** The format to read as: the select's choice, else by content, else by the file's extension. */
export function chosenFormat(
  selected: string,
  content: string,
  fileName: string | undefined,
): ImportFormat | undefined {
  return chooseImportFormat(isFormat(selected) ? selected : undefined, content, fileName);
}

/**
 * The "Which list" choices: all of them first, then each list with its count;
 * none for a file of one list. (An unnamed list shares the empty value with
 * "all of them", so choosing it reads everything.)
 */
export function listOptions(lists: ImportList[]): Option[] {
  if (lists.length < 2) return [];
  const total = lists.reduce((sum, list) => sum + list.count, 0);
  return [
    { value: "", label: `All of them (${total} songs)` },
    ...lists.map((list) => ({ value: list.name, label: `${list.name === "" ? "(unnamed)" : list.name} (${list.count})` })),
  ];
}

function sizeOf(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${bytes} B`;
}

/** What to tell the person when a file is more than can be sent; undefined when it can be. */
export function tooLarge(bytes: number, limit: number): string | undefined {
  return bytes > limit
    ? `This file is ${sizeOf(bytes)}; the most that can be sent is ${sizeOf(limit)}.`
    : undefined;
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
