/** What changed between two versions of a list. */

import { normaliseIsrc } from "../services/isrc.js";
import type { SongInfo, Version } from "./model.js";

export interface VersionDiff {
  renamed?: { from: string; to: string };
  added: { id: string; info?: SongInfo; count: number }[];
  removed: { id: string; info?: SongInfo; count: number }[];
  /** A removed id and an added id that are the same song (same ISRC): the service swapped one for the other. */
  swapped: { from: string; to: string; info?: SongInfo }[];
  /** Songs in both whose relative order changed. */
  moved: number;
  same: boolean;
}

function counts(ids: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const id of ids) {
    map.set(id, (map.get(id) ?? 0) + 1);
  }
  return map;
}

/** Length of a longest strictly increasing subsequence, in O(n log n). */
function longestIncreasing(values: readonly number[]): number {
  const tails: number[] = [];
  for (const value of values) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (tails[mid]! < value) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    tails[low] = value;
  }
  return tails.length;
}

/** Songs in both that are off a longest common subsequence of the two orders; copies match in order. */
function movedCount(before: readonly string[], after: readonly string[]): number {
  const kept = (ids: readonly string[], other: Map<string, number>): string[] => {
    const seen = new Map<string, number>();
    const out: string[] = [];
    for (const id of ids) {
      const n = (seen.get(id) ?? 0) + 1;
      seen.set(id, n);
      if (n <= (other.get(id) ?? 0)) {
        out.push(`${n}\0${id}`);
      }
    }
    return out;
  };
  const a = kept(before, counts(after));
  const b = kept(after, counts(before));
  // Every label is unique, so the common subsequence is the longest increasing run of positions.
  const position = new Map(a.map((label, i) => [label, i]));
  const positions = b.map((label) => position.get(label)!);
  return a.length - longestIncreasing(positions);
}

export function diffVersions(before: Version, after: Version, songs: Record<string, SongInfo>): VersionDiff {
  const [was, now] = [counts(before.ids), counts(after.ids)];
  const added: VersionDiff["added"] = [];
  const removed: VersionDiff["removed"] = [];
  const entry = (id: string, count: number) => (songs[id] === undefined ? { id, count } : { id, info: songs[id], count });
  for (const [id, count] of now) {
    const more = count - (was.get(id) ?? 0);
    if (more > 0) {
      added.push(entry(id, more));
    }
  }
  for (const [id, count] of was) {
    const fewer = count - (now.get(id) ?? 0);
    if (fewer > 0) {
      removed.push(entry(id, fewer));
    }
  }

  const swapped: VersionDiff["swapped"] = [];
  const isrcOf = (id: string): string | undefined => {
    const isrc = songs[id]?.isrc;
    return isrc === undefined || isrc === "" ? undefined : normaliseIsrc(isrc);
  };
  for (const gone of removed) {
    const isrc = isrcOf(gone.id);
    if (isrc === undefined) {
      continue;
    }
    for (const came of added) {
      while (gone.count > 0 && came.count > 0 && isrcOf(came.id) === isrc) {
        swapped.push(came.info === undefined ? { from: gone.id, to: came.id } : { from: gone.id, to: came.id, info: came.info });
        gone.count--;
        came.count--;
      }
    }
  }
  const remaining = <T extends { count: number }>(list: T[]): T[] => list.filter((item) => item.count > 0);

  const diff: VersionDiff = {
    added: remaining(added),
    removed: remaining(removed),
    swapped,
    moved: movedCount(before.ids, after.ids),
    same: false,
  };
  if (before.name !== after.name) {
    diff.renamed = { from: before.name, to: after.name };
  }
  diff.same = diff.renamed === undefined && added.length === 0 && removed.length === 0 && diff.moved === 0;
  return diff;
}

const SHOWN = 3;

function label(id: string, info?: SongInfo): string {
  if (info?.title === undefined || info.title === "") {
    return id;
  }
  return info.artist === undefined || info.artist === "" ? info.title : `${info.title} - ${info.artist}`;
}

function listLine(verb: string, items: VersionDiff["added"]): string {
  const total = items.reduce((sum, item) => sum + item.count, 0);
  const shown = items.slice(0, SHOWN);
  const more = total - shown.reduce((sum, item) => sum + item.count, 0);
  const names = shown.map((item) => label(item.id, item.info)).join(", ");
  return `${verb} ${total} ${total === 1 ? "song" : "songs"}: ${names}${more > 0 ? `, and ${more} more` : ""}.`;
}

export function formatDiff(diff: VersionDiff): string {
  const lines: string[] = [];
  if (diff.renamed !== undefined) {
    lines.push(`Renamed from "${diff.renamed.from}" to "${diff.renamed.to}".`);
  }
  if (diff.added.length > 0) {
    lines.push(listLine("Added", diff.added));
  }
  if (diff.removed.length > 0) {
    lines.push(listLine("Removed", diff.removed));
  }
  if (diff.swapped.length === 1) {
    lines.push("1 song was swapped by the service for another copy of it.");
  } else if (diff.swapped.length > 1) {
    lines.push(`${diff.swapped.length} songs were swapped by the service for other copies of them.`);
  }
  if (diff.moved > 0) {
    lines.push(`${diff.moved} ${diff.moved === 1 ? "song" : "songs"} moved.`);
  }
  return lines.length === 0 ? "Nothing changed." : lines.join("\n");
}
