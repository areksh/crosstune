/**
 * What the Split view decides apart from the page: the labels, the way of
 * splitting read from its fields, and the lines it shows. Pure, so it is
 * tested here and the view (src/web/views/split.ts) stays glue.
 */

import {
  leftOutText,
  notCopiedText,
  unknownText,
  type SplitBy,
  type SplitResult,
  type SplitWay,
} from "../features/split.js";
import type { PlaylistId } from "../services/ids.js";

const WAY_LABELS: Record<SplitWay, string> = {
  decade: "By decade",
  genre: "By genre",
  artist: "By artist",
  "year-added": "By year added",
  quality: "By quality",
  length: "Into parts of a length",
  count: "Into parts of a number of songs",
};

export function wayLabel(way: SplitWay): string {
  return WAY_LABELS[way];
}

export interface SplitFields {
  way: string;
  top: string;
  rest: boolean;
  minutes: string;
  tracks: string;
}

function whole(text: string, what: string, max: number): number {
  const value = /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${what} must be a whole number from 1 to ${max}.`);
  }
  return value;
}

/** The way of splitting the fields describe; throws the message to show for a bad number. */
export function byFrom(fields: SplitFields): SplitBy {
  switch (fields.way) {
    case "artist":
      return { way: "artist", top: whole(fields.top, "Top", 50), rest: fields.rest };
    case "length":
      return { way: "length", minutes: whole(fields.minutes, "Minutes", 1440) };
    case "count":
      return { way: "count", tracks: whole(fields.tracks, "Songs", 10000) };
    default:
      return { way: fields.way as "decade" | "genre" | "year-added" | "quality" };
  }
}

/** "12 songs, 0:48": the songs and their length in hours and minutes. */
export function partLine(part: { count: number; seconds: number }): string {
  const hours = Math.floor(part.seconds / 3600);
  const minutes = Math.floor((part.seconds % 3600) / 60);
  return `${part.count} song${part.count === 1 ? "" : "s"}, ${hours}:${String(minutes).padStart(2, "0")}`;
}

export function saveLabel(n: number): string {
  return n === 0 ? "Nothing to create" : `Create ${n} playlist${n === 1 ? "" : "s"}`;
}

/** Songs that went to the last, "Unknown ..." playlist. */
export function unknownLine(by: SplitBy, n: number): string {
  return unknownText(by, n);
}

/** Songs in no part, when the artist split has no "Other artists" playlist. */
export function leftOutLine(n: number): string {
  return leftOutText(n);
}

/** Local files, in no part. */
export function notCopiedLine(n: number): string {
  return notCopiedText(n);
}

/**
 * Where a row stands after a save: `made` (a playlist was made and filled),
 * `unfilled` (made but could not be filled), or `todo` (never created, so it
 * may be sent). A made or unfilled row is never sent again.
 */
export type RowSaved =
  | { kind: "todo" }
  | { kind: "made"; playlistId: PlaylistId; name: string }
  | { kind: "unfilled"; playlistId: PlaylistId; name: string; error: string };

/**
 * Each row's state after a save, matched by the name the row was sent with
 * (`sent`, absent for a row that was not sent). A row made by an earlier save
 * stays as it was.
 */
export function afterSave(
  rows: readonly { saved: RowSaved; sent?: string }[],
  result: SplitResult,
): RowSaved[] {
  return rows.map(({ saved, sent }): RowSaved => {
    if (saved.kind !== "todo" || sent === undefined) {
      return saved;
    }
    const name = sent.trim();
    const made = result.made.find((m) => m.name === name);
    if (made !== undefined) {
      return { kind: "made", playlistId: made.playlistId, name };
    }
    const failed = result.failed.find((f) => f.name === name);
    return failed?.playlistId !== undefined
      ? { kind: "unfilled", playlistId: failed.playlistId, name, error: failed.error }
      : saved;
  });
}

/**
 * What pressing Save would send: the ticked rows never made (their indexes),
 * the button's label, and whether it is off (nothing to send, or one of them
 * has no name). Rows made or left unfilled count for nothing, ticked or not.
 */
export function toSend(rows: readonly { saved: RowSaved; ticked: boolean; name: string }[]): {
  send: number[];
  label: string;
  disabled: boolean;
  unnamed: boolean;
} {
  const send = rows.flatMap((row, index) => (row.saved.kind === "todo" && row.ticked ? [index] : []));
  const unnamed = send.some((index) => rows[index]!.name.trim() === "");
  return { send, label: saveLabel(send.length), disabled: send.length === 0 || unnamed, unnamed };
}
