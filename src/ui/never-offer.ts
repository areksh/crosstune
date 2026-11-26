/** The offer to put removed artists on the never-list, and the managed form's wording. */

import { removedNotOnNever, type RemovedArtists } from "../features/never-list.js";
import type { Settings } from "../settings/model.js";

export type { RemovedArtists };

const MOST_LINES = 10;

/**
 * What to offer: the names the list does not catch yet, and the patterns not
 * on it yet (the same text); nothing when the settings are unknown or the
 * offer is off. Nothing to offer is both lists empty.
 */
export function neverOffer(settings: Settings | undefined, removed: RemovedArtists): RemovedArtists {
  if (settings === undefined || !settings.offerNeverAfterRemove) {
    return { names: [], patterns: [] };
  }
  return removedNotOnNever(settings.never, removed);
}

/** The lines to list in the offer: the names, then each pattern marked so; at most ten, then "and N more". */
export function offerLines(offer: RemovedArtists): string[] {
  const all = [...offer.names, ...offer.patterns.map((pattern) => `${pattern} (pattern)`)];
  const lines = all.slice(0, MOST_LINES);
  if (all.length > MOST_LINES) {
    lines.push(`and ${all.length - MOST_LINES} more`);
  }
  return lines;
}

/** The managed form's first option: what "as in Settings" comes to. */
export function managedNeverLabel(byDefault: boolean): string {
  return `As in Settings (${byDefault ? "applied" : "not applied"})`;
}
