/** The offer to put removed artists on the never-list, and the managed form's wording. */

import { artistsNotOnNever } from "../features/never-list.js";
import type { Settings } from "../settings/model.js";

const MOST_NAMES = 10;

/** The removed artists to offer: none when the settings are unknown or the offer is off. */
export function neverOffer(settings: Settings | undefined, removed: readonly string[]): string[] {
  if (settings === undefined || !settings.offerNeverAfterRemove) {
    return [];
  }
  return artistsNotOnNever(settings.never, removed);
}

/** The names to list in the offer: at most ten, then "and N more". */
export function offerLines(names: readonly string[]): string[] {
  const lines = names.slice(0, MOST_NAMES);
  if (names.length > MOST_NAMES) {
    lines.push(`and ${names.length - MOST_NAMES} more`);
  }
  return lines;
}

/** The managed form's first option: what "as in Settings" comes to. */
export function managedNeverLabel(byDefault: boolean): string {
  return `As in Settings (${byDefault ? "applied" : "not applied"})`;
}
