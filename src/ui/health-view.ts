/**
 * What the Library health page says, as text: the headline, each section's
 * title, a line per finding, and the decisions about the fixes (which rows
 * are ticked, what a fix sends, what is left after it). DOM-free and tested;
 * src/web/views/health.ts draws it. Only types from the feature, and the
 * import-free titles module: the page bundle must not pull in the server's
 * modules.
 */

import { followedText, HEALTH_TITLES, type FindingKey } from "../features/health-titles.js";
import type { HealthReport } from "../features/health.js";

export type { FindingKey };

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

export function sectionTitle(key: FindingKey, total: number): string {
  return `${HEALTH_TITLES[key]} (${total})`;
}

export function headline(report: HealthReport): string {
  const found = FINDINGS.filter((key) => report[key].total > 0).length;
  return found === 0 ? "Nothing to tidy." : `${found} thing${found === 1 ? "" : "s"} to look at.`;
}

const counted = (n: number, noun: string): string => `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
const songs = (n: number): string => counted(n, "song");

export function albumLine(item: { artist: string; title: string; saved: number; of?: number }): string {
  const how = item.of === undefined ? songs(item.saved) : `${item.saved} of ${item.of} songs`;
  return `${item.artist} – ${item.title}: ${how}`;
}

/** An album favourited in several editions, each by its version and year ("standard" when it has neither). */
export function doubleLine(item: HealthReport["doubleAlbums"]["items"][number]): string {
  const editions = item.editions
    .map((edition) => [edition.version, edition.releaseDate?.slice(0, 4)].filter((part) => part !== undefined).join(", "))
    .map((text) => (text === "" ? "standard" : text));
  return `${item.artist} – ${item.title}: ${editions.join(" and ")}`;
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

/** That the followed playlists were not read, as the CLI says it; "" when there are none. */
export function followedLine(report: Pick<HealthReport, "followed">): string {
  return followedText(report.followed.total);
}

/** The CLI refuses the same fix: the list may be too long when a playlist was not read. */
export function canSaveOrphans(report: Pick<HealthReport, "unread">): boolean {
  return report.unread.length === 0;
}

export const ORPHANS_NOT_OFFERED = "Not offered while some playlists cannot be read.";

export function createdLine(name: string, added: number): string {
  return `Created "${name}" with ${songs(added)}.`;
}

/** The two fixes that send the rows ticked. */
export type FixKind = "albums" | "artists";

/** A row of a finding with a fix: its id (none: it cannot be sent), its text, and whether it starts ticked. */
export interface FixRow {
  id?: string;
  line: string;
  ticked: boolean;
}

/**
 * The rows of the albums or the artists finding: every album ticked but the
 * compilations, every artist with an id ticked; an artist without one cannot
 * be followed, and says so.
 */
export function fixRows(report: HealthReport, kind: FixKind): FixRow[] {
  return kind === "albums"
    ? report.partAlbums.items.map((item) => ({ id: item.albumId, line: albumLine(item), ticked: item.various !== true }))
    : report.unfollowedArtists.items.map((item) =>
        item.id === undefined
          ? { line: `${item.name}: ${songs(item.saved)} (cannot be followed from here)`, ticked: false }
          : { id: item.id, line: `${item.name}: ${songs(item.saved)}`, ticked: true },
      );
}

/** The ids a fix sends: the rows shown that are ticked, in their order. */
export function tickedIds(rows: readonly FixRow[], ticks: ReadonlySet<string>): string[] {
  return rows.flatMap((row) => (row.id !== undefined && ticks.has(row.id) ? [row.id] : []));
}

/** The fix's button, with the number of rows ticked. */
export function fixLabel(kind: FixKind, ticked: number): string {
  return kind === "albums"
    ? `Add ${counted(ticked, "album")} to my favourites`
    : `Follow ${counted(ticked, "artist")}`;
}

/** The question before a fix, since the write is one click from a report. */
export function confirmQuestion(kind: FixKind, count: number): string {
  return kind === "albums" ? `Add ${counted(count, "album")} to your favourites?` : `Follow ${counted(count, "artist")}?`;
}

export const CHECK_AGAIN = "Check again to see the rest.";

/**
 * What a fix did: the service adds only what is not there yet, so fewer added
 * than sent means the rest were already there. `rest`: more remain than are
 * shown, so another check would show them.
 */
export function resultLine(kind: FixKind, added: number, sent: number, rest = false): string {
  const already = sent - added;
  const were = (n: number): string => `${n} ${n === 1 ? "was" : "were"}`;
  let line: string;
  if (added === 0) {
    line = kind === "albums" ? "Nothing to add: they were already in your favourites." : "Nothing to add: you already follow them.";
  } else if (kind === "albums") {
    line = `Added ${counted(added, "album")} to your favourites${already > 0 ? `; ${were(already)} already there` : ""}.`;
  } else {
    line = `Now following ${counted(added, "artist")}${already > 0 ? `; ${were(already)} already followed` : ""}.`;
  }
  return rest ? `${line} ${CHECK_AGAIN}` : line;
}

/** A section after a fix: the rows sent are gone and its count is lower; `rest` when more remain than are shown. */
export function afterFix<R extends FixRow>(
  section: { total: number; rows: readonly R[] },
  sent: readonly string[],
): { total: number; rows: R[]; rest: boolean } {
  const gone = new Set(sent);
  const rows = section.rows.filter((row) => row.id === undefined || !gone.has(row.id));
  const total = section.total - (section.rows.length - rows.length);
  return { total, rows, rest: total > rows.length };
}
