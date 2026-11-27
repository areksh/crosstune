/** Thinning a list's versions with age. Days and weeks are local: a week starts on Monday. */

import type { ListHistory, Version } from "./model.js";

export const KEEP = { allDays: 7, dailyDays: 60, weeklyDays: 365 } as const;

const DAY = 86_400_000;

const dayKey = (d: Date): string => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

function weekKey(d: Date): string {
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  return dayKey(monday);
}

/**
 * Every version for 7 days, the latest of each day to 60, the latest of each
 * week to a year, nothing older; but the newest version always, and a deleted
 * one until it is itself a year old, with the content before it for as long. Returns `history` itself when nothing goes.
 */
export function thin(history: ListHistory, now: Date): ListHistory {
  const { versions } = history;
  const keep = new Array<boolean>(versions.length).fill(false);
  const lastOfGroup = new Map<string, number>();
  versions.forEach((version, i) => {
    const at = new Date(version.at);
    const age = (now.getTime() - at.getTime()) / DAY;
    if (i === versions.length - 1 || (version.deleted === true && age < KEEP.weeklyDays) || age < KEEP.allDays) {
      keep[i] = true;
    } else if (age < KEEP.dailyDays) {
      lastOfGroup.set(`d${dayKey(at)}`, i);
    } else if (age < KEEP.weeklyDays) {
      lastOfGroup.set(`w${weekKey(at)}`, i);
    }
  });
  for (const i of lastOfGroup.values()) {
    keep[i] = true;
  }
  // A kept deleted marker keeps the content before it: that is what brings the list back.
  versions.forEach((version, i) => {
    if (version.deleted === true && keep[i]) {
      for (let j = i - 1; j >= 0; j--) {
        if (versions[j]!.deleted !== true) {
          keep[j] = true;
          break;
        }
      }
    }
  });
  if (keep.every(Boolean)) {
    return history;
  }
  const kept: Version[] = versions.filter((_, i) => keep[i]);
  const named = new Set(kept.flatMap((version) => version.ids));
  const songs = Object.fromEntries(Object.entries(history.songs).filter(([id]) => named.has(id)));
  return { ...history, versions: kept, songs };
}
