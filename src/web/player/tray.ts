/**
 * The compare tray: songs collected with "+ Compare" on any row, shown as a
 * "Compare (n)" chip in the player bar. Held in sessionStorage so it survives
 * the page reloads a tool or service tab causes. DOM glue over
 * src/ui/player/compare-tray.ts.
 */

import type { Track } from "../api.js";
import { addToTray, removeFromTray } from "../../ui/player/compare-tray.js";

const KEY = "crosstune.compareTray";
/** A listener that returns false (its row is gone) is dropped. */
const listeners: Array<() => boolean | void> = [];
let tray: Track[] | undefined;

export function trayTracks(): Track[] {
  if (tray === undefined) {
    try {
      const raw: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
      tray = Array.isArray(raw) ? raw.filter((t): t is Track => typeof t === "object" && t !== null && typeof (t as Track).id === "string") : [];
    } catch {
      tray = [];
    }
  }
  return tray;
}

function set(next: Track[]): void {
  tray = next;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Not kept across a reload.
  }
  for (const listener of [...listeners]) {
    if (listener() === false) listeners.splice(listeners.indexOf(listener), 1);
  }
}

export function inTray(id: string): boolean {
  return trayTracks().some((t) => t.id === id);
}

/** Add a song; the reason when it was refused. */
export function addToCompare(track: Track): "full" | "already" | undefined {
  const result = addToTray(trayTracks(), track);
  if (result.refused === undefined) set(result.tray);
  return result.refused;
}

export function removeFromCompare(id: string): void {
  set(removeFromTray(trayTracks(), id));
}

export function clearCompare(): void {
  set([]);
}

export function onTrayChange(listener: () => boolean | void): void {
  listeners.push(listener);
}
