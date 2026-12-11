/** Thinning a list's versions with age. Days and weeks are local: a week starts on Monday. */

import type { Preferences } from "../settings/preferences.js";
import type { ListHistory, Version } from "./model.js";

export interface ThinKeep {
  allDays: number;
  dailyDays: number;
  weeklyDays: number;
}

/** The default: what the preferences hold until they are changed. */
export const KEEP: ThinKeep = { allDays: 7, dailyDays: 60, weeklyDays: 365 };

/** The keep that the saved preferences name. */
export const keepOf = (kept: Preferences["kept"]): ThinKeep => ({
  allDays: kept.snapshotAllDays,
  dailyDays: kept.snapshotDailyDays,
  weeklyDays: kept.snapshotWeeklyDays,
});

const DAY = 86_400_000;

const dayKey = (d: Date): string => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

function weekKey(d: Date): string {
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  return dayKey(monday);
}

/**
 * Every version for `keep.allDays` (7 by default), the latest of each day to
 * `dailyDays` (60), the latest of each week to `weeklyDays` (a year), nothing older; but the newest version always, and a deleted
 * one until it is itself a year old, with the content before it for as long. Returns `history` itself when nothing goes.
 */
export function thin(history: ListHistory, now: Date, keep: ThinKeep = KEEP): ListHistory {
  const { versions } = history;
  const kept = new Array<boolean>(versions.length).fill(false);
  const lastOfGroup = new Map<string, number>();
  versions.forEach((version, i) => {
    const at = new Date(version.at);
    const age = (now.getTime() - at.getTime()) / DAY;
    if (i === versions.length - 1 || (version.deleted === true && age < keep.weeklyDays) || age < keep.allDays) {
      kept[i] = true;
    } else if (age < keep.dailyDays) {
      lastOfGroup.set(`d${dayKey(at)}`, i);
    } else if (age < keep.weeklyDays) {
      lastOfGroup.set(`w${weekKey(at)}`, i);
    }
  });
  for (const i of lastOfGroup.values()) {
    kept[i] = true;
  }
  // A kept deleted marker keeps the content before it: that is what brings the list back.
  versions.forEach((version, i) => {
    if (version.deleted === true && kept[i]) {
      for (let j = i - 1; j >= 0; j--) {
        if (versions[j]!.deleted !== true) {
          kept[j] = true;
          break;
        }
      }
    }
  });
  if (kept.every(Boolean)) {
    return history;
  }
  const remaining: Version[] = versions.filter((_, i) => kept[i]);
  const named = new Set(remaining.flatMap((version) => version.ids));
  const songs = Object.fromEntries(Object.entries(history.songs).filter(([id]) => named.has(id)));
  return { ...history, versions: remaining, songs };
}

/** How many versions `thin` with `keep` would remove, across the histories; nothing is changed. */
export function countThinned(histories: readonly ListHistory[], now: Date, keep: ThinKeep): number {
  return histories.reduce((n, history) => n + history.versions.length - thin(history, now, keep).versions.length, 0);
}
