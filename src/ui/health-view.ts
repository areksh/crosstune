/**
 * What the Library health page says, as text: the headline, each section's
 * title, a line per finding, and the decisions about the fixes. DOM-free and
 * tested; src/web/views/health.ts draws it. Types only from the feature: the
 * page bundle must not pull in the server's modules.
 */

import type { HealthReport } from "../features/health.js";

export type FindingKey =
  | "orphans"
  | "partAlbums"
  | "quietArtists"
  | "unfollowedArtists"
  | "doubleAlbums"
  | "emptyPlaylists"
  | "twinPlaylists";

/** The findings in the order the page lists them. */
export const FINDINGS: readonly FindingKey[] = [
  "orphans",
  "partAlbums",
  "quietArtists",
  "unfollowedArtists",
  "doubleAlbums",
  "emptyPlaylists",
  "twinPlaylists",
];

const TITLES: Record<FindingKey, string> = {
  orphans: "Favourite songs in no playlist",
  partAlbums: "Albums mostly saved but not favourited",
  quietArtists: "Favourite artists with nothing saved",
  unfollowedArtists: "Artists you save a lot but do not follow",
  doubleAlbums: "Albums favourited in two editions",
  emptyPlaylists: "Empty playlists",
  twinPlaylists: "Playlists that are nearly the same",
};

/** The most ids one fix sends. */
export const APPLY_LIMIT = 500;

export function sectionTitle(key: FindingKey, total: number): string {
  return `${TITLES[key]} (${total})`;
}

export function headline(report: HealthReport): string {
  const found = FINDINGS.filter((key) => report[key].total > 0).length;
  return found === 0 ? "Nothing to tidy." : `${found} thing${found === 1 ? "" : "s"} to look at.`;
}

const songs = (count: number): string => `${count} song${count === 1 ? "" : "s"}`;

export function albumLine(item: { artist: string; title: string; saved: number; of?: number }): string {
  const how = item.of === undefined ? songs(item.saved) : `${item.saved} of ${item.of} songs`;
  return `${item.artist} -- ${item.title}: ${how}`;
}

type Twin = HealthReport["twinPlaylists"]["items"][number];

export function twinLine(item: Twin): string {
  return item.identical
    ? `${item.a.name} and ${item.b.name}: the same ${songs(item.a.count)}`
    : `${item.a.name} (${item.a.count}) and ${item.b.name} (${item.b.count}): ${songs(item.shared)} in common`;
}

/** "and 50 more" when the list shows fewer than its total, else nothing. */
export function moreLine(total: number, shown: number): string {
  return total > shown ? `and ${total - shown} more` : "";
}

export function unreadLine(unread: readonly unknown[]): string {
  return unread.length === 0
    ? ""
    : `${unread.length} playlist${unread.length === 1 ? "" : "s"} could not be read; songs only in them may be listed as in no playlist.`;
}

/** The CLI refuses the same fix: the list may be too long when a playlist was not read. */
export function canSaveOrphans(report: Pick<HealthReport, "unread">): boolean {
  return report.unread.length === 0;
}

export const ORPHANS_NOT_OFFERED = "Not offered while some playlists cannot be read.";

/** An artist without an id cannot be followed. */
export function followHint(items: readonly { id?: unknown }[]): string {
  const without = items.filter((item) => item.id === undefined).length;
  return without === 0 ? "" : `${without} of them cannot be followed from here.`;
}

/** The ids one fix sends, how many are left for another run, and how to word the result. */
export function applyBatch<T>(ids: readonly T[]): {
  send: T[];
  rest: number;
  resultLine: (added: number, noun: "albums" | "artists") => string;
} {
  const send = ids.slice(0, APPLY_LIMIT);
  const rest = ids.length - send.length;
  return {
    send,
    rest,
    resultLine: (added, noun) =>
      rest > 0
        ? `Added ${added}; run the check again for the rest.`
        : `Added ${added} ${added === 1 ? noun.slice(0, -1) : noun}.`,
  };
}

/** The question before a fix, since the write is one click from a report. */
export function confirmQuestion(noun: "albums" | "artists", count: number): string {
  const one = count === 1;
  return noun === "albums"
    ? `Add ${count} ${one ? "album" : "albums"} to your favourites?`
    : `Follow ${count} ${one ? "artist" : "artists"}?`;
}
