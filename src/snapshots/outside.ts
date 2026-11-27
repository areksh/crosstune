/** Which versions of a list were made by something other than crosstune. Pure. */

import type { HistoryEntry, Operation } from "../features/history.js";
import { serviceOf, type AnyId } from "../services/ids.js";
import type { ListHistory, ListKey } from "./model.js";

const FAVOURITE_TYPE = { "favourite-tracks": "tracks", "favourite-albums": "albums", "favourite-artists": "artists" } as const;

function serviceOfId(id: AnyId): string | undefined {
  try {
    return serviceOf(id);
  } catch {
    return undefined;
  }
}

/** Whether the operation wrote to the list: any operation naming the playlist, or any add or remove of that kind on that service. */
function writesTo(op: Operation, key: ListKey): boolean {
  if (op.kind === "add-favourites" || op.kind === "remove-favourites") {
    return key.kind !== "playlist" && op.type === FAVOURITE_TYPE[key.kind] && op.ids.some((id) => serviceOfId(id) === key.service);
  }
  return key.kind === "playlist" && String(op.playlistId) === key.id;
}

/**
 * The versions (after the first) that no History entry accounts for: none
 * holds an operation that wrote to the list between the version before and
 * this one, the entry's time being later than the first and not later than
 * the second (for the newest version, `until`, when its list was read, if later). An entry that failed part-way still counts: crosstune did write.
 */
export function changedOutside(
  history: ListHistory,
  entries: readonly HistoryEntry[],
  until?: Date,
): { at: string; previous: string }[] {
  const outside: { at: string; previous: string }[] = [];
  history.versions.forEach((version, i) => {
    const previous = history.versions[i - 1];
    if (previous === undefined) {
      return;
    }
    const from = Date.parse(previous.at);
    // The newest version's window ends when its list was read, which is after the capture's own time.
    const to = i === history.versions.length - 1 && until !== undefined ? Math.max(Date.parse(version.at), until.getTime()) : Date.parse(version.at);
    const written = entries.some((entry) => {
      const at = Date.parse(entry.at);
      return at > from && at <= to && entry.ops.some((op) => writesTo(op, history.key));
    });
    if (!written) {
      outside.push({ at: version.at, previous: previous.at });
    }
  });
  return outside;
}
