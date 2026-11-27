/** The lists captured and their versions, as lines for the CLI. Pure. */

import type { HistoryEntry } from "../features/history.js";
import { labelOf } from "../services/errors.js";
import { serviceOf, type PlaylistId } from "../services/ids.js";
import { SERVICES, type ServiceName } from "../services/names.js";
import type { ListHistory, ListKey, ListKind } from "./model.js";
import { changedOutside } from "./outside.js";

/** A list as a command names it. */
export type ListRef =
  | { kind: "playlist"; id: PlaylistId }
  | { kind: "favourite-tracks" | "favourite-albums" | "favourite-artists"; service?: ServiceName };

/**
 * The list of `keys` that `ref` names.
 *
 * @throws {Error} when none is kept, or a favourites list is kept for more than one service and none was named.
 */
export function resolveList(ref: ListRef, keys: readonly ListKey[]): ListKey {
  const none = new Error("No versions of that list are kept.");
  if (ref.kind === "playlist") {
    const found = keys.find((key) => key.kind === "playlist" && key.id === ref.id && key.service === serviceOf(ref.id));
    if (found === undefined) {
      throw none;
    }
    return found;
  }
  const kept = keys.filter((key) => key.kind === ref.kind && (ref.service === undefined || key.service === ref.service));
  const [only, ...others] = kept;
  if (only === undefined) {
    throw none;
  }
  if (others.length > 0) {
    const names = SERVICES.filter((service) => kept.some((key) => key.service === service)).join(", ");
    throw new Error(`More than one service has that list (${names}): add --service <name>.`);
  }
  return only;
}

export interface ListRow {
  key: ListHistory["key"];
  name: string;
  versions: number;
  newest: string;
  deleted: boolean;
  /** Whether the newest version is one nothing in History accounts for. */
  outside: boolean;
}

const OUTSIDE = "(changed outside crosstune)";

/** The index of the version `text` names: a number counted back from the newest (0 is the newest), or the start of a date-time. */
export function pickVersion(history: ListHistory, text: string): number {
  const count = history.versions.length;
  if (/^\d{1,6}$/.test(text)) {
    const back = Number(text);
    if (back >= count) {
      throw new Error(`The list only has ${count} version${count === 1 ? "" : "s"}: use 0 to ${count - 1}, or a date`);
    }
    return count - 1 - back;
  }
  const wanted = text.trim().replace(" ", "T");
  if (!/^\d{4}-\d{2}(-\d{2}(T[\d:.]*Z?)?)?$/.test(wanted)) {
    throw new Error(`"${text}" is not a number or a date: use a number counted back from the newest (0 is the newest) or a date such as 2026-03-02`);
  }
  const found = history.versions.map((version, i) => ({ i, at: version.at })).filter(({ at }) => at.startsWith(wanted));
  if (found.length === 0) {
    throw new Error(`The list has no version at ${text}`);
  }
  const exact = found.find(({ at }) => at === wanted);
  if (found.length > 1 && exact === undefined) {
    throw new Error(`More than one version starts with ${text}: be more exact`);
  }
  return (exact ?? (found[0] as { i: number })).i;
}

/** Every list with how many versions it holds, sorted by service, kind and name. */
export function rowsOf(histories: readonly ListHistory[], entries: readonly HistoryEntry[]): ListRow[] {
  const order: ListKind[] = ["playlist", "favourite-tracks", "favourite-albums", "favourite-artists"];
  return histories
    .map((history): ListRow => {
      const newest = history.versions[history.versions.length - 1];
      return {
        key: history.key,
        name: newest?.name ?? "",
        versions: history.versions.length,
        newest: newest?.at ?? "",
        deleted: newest?.deleted === true,
        outside: newest !== undefined && changedOutside(history, entries).some((change) => change.at === newest.at),
      };
    })
    .sort(
      (a, b) =>
        a.key.service.localeCompare(b.key.service) || order.indexOf(a.key.kind) - order.indexOf(b.key.kind) || a.name.localeCompare(b.name),
    );
}

/** "2026-03-03 05:00 UTC". */
function when(at: string): string {
  return `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
}

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

export function rowLine(row: ListRow): string {
  const where = row.key.kind === "playlist" ? `${labelOf(row.key.service)} playlist ${row.key.id}` : labelOf(row.key.service);
  const marks = [row.deleted ? "deleted" : undefined, row.outside ? OUTSIDE : undefined].filter((mark) => mark !== undefined);
  return `${row.name} (${where}): ${plural(row.versions, "version")}, newest ${when(row.newest)}${marks.length === 0 ? "" : ` ${marks.join(" ")}`}`;
}

/** A list's versions, newest first, numbered back from the newest as `diff` takes them. */
export function versionLines(history: ListHistory, entries: readonly HistoryEntry[]): string[] {
  const outside = new Set(changedOutside(history, entries).map((change) => change.at));
  return history.versions
    .map((version, i) => ({ version, back: history.versions.length - 1 - i }))
    .reverse()
    .map(({ version, back }) => {
      const what = version.deleted === true ? "deleted" : plural(version.ids.length, "song");
      return `${back}  ${when(version.at)}  ${what}${outside.has(version.at) ? `  ${OUTSIDE}` : ""}`;
    });
}
