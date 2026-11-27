/**
 * What the Split view decides apart from the page: the labels, the way of
 * splitting read from its fields, and the lines it shows. Pure, so it is
 * tested here and the view (src/web/views/split.ts) stays glue.
 */

import type { SplitBy, SplitWay } from "../features/split.js";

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
  const what = by.way === "decade" ? "decade" : by.way === "genre" ? "genre" : "year";
  return `${n} songs have no ${what} and are in the last playlist.`;
}
