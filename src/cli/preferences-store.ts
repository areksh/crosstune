/** The preferences on disk: the `preferences` section of settings.json. */

import {
  applyPreferencesChange,
  readPreferences,
  resetPreferences,
  toStoredPreferences,
  type PreferenceGroup,
  type Preferences,
} from "../settings/preferences.js";
import { fileSettings } from "./settings-store.js";

export interface PreferencesStore {
  read(): Preferences;
  /** @throws {PreferencesError} for a change that cannot be taken; nothing is written then. */
  update(change: unknown): Preferences;
  /** One group, or all of them, back at the defaults. */
  reset(group?: PreferenceGroup): Preferences;
}

export function filePreferences(dir?: string): PreferencesStore {
  const section = fileSettings(dir).section("preferences");
  const change = (make: (current: Preferences) => Preferences): Preferences => {
    let next: Preferences | undefined;
    section.update((raw) => {
      next = make(readPreferences(raw));
      return toStoredPreferences(next);
    });
    return next ?? readPreferences(section.read());
  };
  return {
    read: () => readPreferences(section.read()),
    update: (c) => change((current) => applyPreferencesChange(current, c)),
    reset: (group) => change((current) => resetPreferences(current, group)),
  };
}

const READ_EVERY_MS = 5_000;

/**
 * The preferences for every reader: read again at most every few seconds, and
 * the defaults when the file cannot be read.
 */
export function preferencesReader(
  dir?: string,
  now: () => number = Date.now,
): (() => Preferences) & { /** Forget what was read, so the next read goes to the file. */ invalidate(): void } {
  let last: { at: number; preferences: Preferences } | undefined;
  const read = () => {
    const t = now();
    if (last === undefined || t - last.at > READ_EVERY_MS) {
      let preferences: Preferences;
      try {
        preferences = filePreferences(dir).read();
      } catch {
        preferences = readPreferences(undefined);
      }
      last = { at: t, preferences };
    }
    return last.preferences;
  };
  return Object.assign(read, {
    invalidate: () => {
      last = undefined;
    },
  });
}
