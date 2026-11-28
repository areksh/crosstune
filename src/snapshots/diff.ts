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

/** Beyond this many matching pairs the exact method is not tried. */
const MAX_PAIRS = 200_000;

/**
 * Songs in both that are off a longest common subsequence of the two orders.
 * Copies are handled by Hunt-Szymanski: each song of `after` in turn lists its
 * positions in `before` from last to first, and the longest strictly increasing
 * run of those positions is the common subsequence. When the matching pairs
 * outnumber MAX_PAIRS, copies are matched first to first in order instead, which
 * can only overcount: the result is then an upper bound.
 */
function movedCount(before: readonly string[], after: readonly string[]): number {
  const [was, now] = [counts(before), counts(after)];
  let common = 0;
  let pairs = 0;
  for (const [id, n] of was) {
    const m = now.get(id) ?? 0;
    common += Math.min(n, m);
    pairs += n * m;
  }
  if (pairs <= MAX_PAIRS) {
    const positions = new Map<string, number[]>();
    before.forEach((id, i) => {
      if (now.has(id)) {
        const list = positions.get(id);
        list === undefined ? positions.set(id, [i]) : list.push(i);
      }
    });
    const sequence: number[] = [];
    for (const id of after) {
      const list = positions.get(id);
      for (let k = (list?.length ?? 0) - 1; k >= 0; k--) {
        sequence.push(list![k]!);
      }
    }
    return common - longestIncreasing(sequence);
  }
  const labelled = (ids: readonly string[], other: Map<string, number>): string[] => {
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
  const a = labelled(before, now);
  const position = new Map(a.map((label, i) => [label, i]));
  return a.length - longestIncreasing(labelled(after, was).map((label) => position.get(label)!));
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
  const counted = diff.added.length + diff.removed.length + diff.swapped.length;
  if (before.name !== after.name) {
    diff.renamed = { from: before.name, to: after.name };
  }
  diff.same = diff.renamed === undefined && counted === 0 && diff.moved === 0;
  return diff;
}

const SHOWN = 3;

/** Control characters (C0, DEL, C1) become spaces and runs of whitespace one, so text cannot reshape a line. */
export function clean(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
}

export function songLabel(id: string, info?: SongInfo): string {
  const title = clean(info?.title ?? "");
  if (title === "") {
    return clean(id);
  }
  const artist = clean(info?.artist ?? "");
  return artist === "" ? title : `${title} - ${artist}`;
}

function listLine(verb: string, items: VersionDiff["added"]): string {
  const total = items.reduce((sum, item) => sum + item.count, 0);
  const shown = items.slice(0, SHOWN);
  const more = total - shown.reduce((sum, item) => sum + item.count, 0);
  const names = shown.map((item) => songLabel(item.id, item.info)).join(", ");
  return `${verb} ${total} ${total === 1 ? "song" : "songs"}: ${names}${more > 0 ? `, and ${more} more` : ""}.`;
}

export function formatDiff(diff: VersionDiff): string {
  const lines: string[] = [];
  if (diff.renamed !== undefined) {
    lines.push(`Renamed from "${clean(diff.renamed.from)}" to "${clean(diff.renamed.to)}".`);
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
