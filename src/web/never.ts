/**
 * The never-list's settings, as the page knows them: read once at start-up and
 * again after every save, and the "ignore my never-list" tick-boxes that show
 * only while the list holds something. Where the settings cannot be read the
 * tick-boxes stay hidden and `settings()` is undefined.
 */

import { neverCount } from "../features/never-list.js";
import type { Settings } from "../settings/model.js";
import { api } from "./api.js";
import { setPreferredService } from "./service.js";

interface SettingsResponse {
  settings: Settings;
  problems: string[];
}

let current: Settings | undefined;
let currentProblems: string[] = [];
let loadError: string | undefined;
/** Told after every read, successful or not: the Settings section refills itself. */
const listeners: Array<() => void> = [];

/** The settings last read, or undefined when they could not be. */
export function settings(): Settings | undefined {
  return current;
}

/** What the server reported about the file's values the last time it was read. */
export function settingsProblems(): readonly string[] {
  return currentProblems;
}

/** Call `listener` after each read. */
export function onSettingsLoaded(listener: () => void): void {
  listeners.push(listener);
}

function showIgnoreBoxes(): void {
  const covered = current !== undefined && neverCount(current.never) > 0;
  for (const label of document.querySelectorAll<HTMLElement>(".never-ignore")) {
    label.hidden = !covered;
    if (!covered) {
      const box = label.querySelector<HTMLInputElement>("input");
      if (box !== null) {
        box.checked = false;
      }
    }
  }
}

/** Read the settings (again). Never throws: a failure leaves them unknown. */
export async function loadSettings(): Promise<void> {
  try {
    const read = await api<SettingsResponse>("GET", "/api/settings");
    current = read.settings;
    setPreferredService(read.settings.defaults?.service ?? null);
    currentProblems = read.problems;
    loadError = undefined;
  } catch (error) {
    current = undefined;
    currentProblems = [];
    loadError = (error as Error).message;
    // The first read decides the page's default service, failing or not: none, then.
    setPreferredService(null);
  }
  showIgnoreBoxes();
  for (const listener of listeners) {
    listener();
  }
}

/** Why the last read failed, if it did. */
export function settingsLoadError(): string | undefined {
  return loadError;
}

/**
 * Change the named parts of the settings, then read them again. Answers what
 * was saved, and the bad values the save dropped from the file.
 */
export async function saveSettings(change: object): Promise<SettingsResponse> {
  const saved = await api<SettingsResponse>("PUT", "/api/settings", change);
  await loadSettings();
  return saved;
}

/** Put artists on the never-list (names, and patterns as they are); the terms that were new. */
export async function addArtistsToNever(removed: { names: readonly string[]; patterns: readonly string[] }): Promise<string[]> {
  const { added } = await api<{ added: string[] }>("POST", "/api/settings/never", {
    ...(removed.names.length > 0 && { artists: removed.names }),
    ...(removed.patterns.length > 0 && { patterns: removed.patterns }),
  });
  await loadSettings();
  return added;
}

/** Whether the tool's "ignore my never-list" box is shown and ticked. */
export function ignoreNever(id: string): boolean {
  const box = document.getElementById(id);
  if (!(box instanceof HTMLInputElement)) {
    return false;
  }
  return box.closest<HTMLElement>(".never-ignore")?.hidden === false && box.checked;
}
