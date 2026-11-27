/**
 * Where a person's saved defaults (ADR-0018) fill the page's forms: which
 * fields, with what, and whether a field may be filled. DOM-free; the page
 * (src/web/defaults.ts) reads and writes the fields. Only types are imported
 * from the settings model, so the page bundle does not take it in.
 *
 * The public and fit fields agree with the command line's table
 * (src/cli/default-flags.ts): the tools that make a new playlist.
 */

import type { ServiceName } from "../services/names.js";
import type { KeepStrategy } from "../features/deduplicate.js";
import type { Defaults } from "../settings/model.js";

/** The "public" tick boxes of the tools that make a new playlist, by id. */
export const PUBLIC_FIELDS: readonly string[] = [
  "playlist-public",
  "album-playlist-public",
  "similar-playlist-public",
  "wp-playlist-public",
  "combine-playlist-public",
  "stats-playlist-public",
  "split-public",
  "releases-playlist-public",
  "ie-import-playlist-public",
  // A new managed playlist's: set by its form each time it opens (see FORM_OWNED).
  "managed-public",
];

/** Health's "Favourites in no playlist" tick is made in code (views/health.ts), so it is not in the page's markup. */
export const CREATED_PUBLIC_FIELD = "health-orphans-public";

/** The "Fit to length" selects. */
export const FIT_FIELDS: readonly string[] = ["playlist-fit", "album-fit", "similar-fit"];

/** The Deduplicator's two selects. */
export const KEEP_FIELDS = { first: "dedup-keep", then: "dedup-keep-then" } as const;

/** Fields a form sets itself each time it opens (a new job takes the default, an existing one its own value). */
const FORM_OWNED: readonly string[] = ["managed-public"];

export interface FieldValues {
  checked: Record<string, boolean>;
  values: Record<string, string>;
}

/**
 * What the defaults say each field holds. A tick box is on or off with the
 * public default; a select appears only when its default is set.
 */
export function fieldValues(defaults: Defaults): FieldValues {
  const checked: Record<string, boolean> = {};
  for (const id of [...PUBLIC_FIELDS, CREATED_PUBLIC_FIELD]) {
    checked[id] = defaults.publicPlaylists;
  }
  const values: Record<string, string> = {};
  if (defaults.fitMinutes !== null) {
    for (const id of FIT_FIELDS) {
      values[id] = String(defaults.fitMinutes);
    }
  }
  const [first, then] = defaults.keep as readonly (KeepStrategy | undefined)[];
  if (first !== undefined) {
    values[KEEP_FIELDS.first] = first;
    values[KEEP_FIELDS.then] = then ?? "";
  }
  return { checked, values };
}

/** An option to add to a "Fit to length" select when the saved length is not one it offers. */
export function fitOptions(existing: readonly string[], fitMinutes: number | null): { value: string; label: string } | undefined {
  if (fitMinutes === null || existing.includes(String(fitMinutes))) {
    return undefined;
  }
  return { value: String(fitMinutes), label: `About ${fitMinutes} minutes` };
}

/** Whether the defaults may set a field: not one the person changed, nor one its form sets itself. */
export function mayFill(id: string, touched: boolean): boolean {
  return !touched && !FORM_OWNED.includes(id);
}

/** The preferred service when it is connected, else the first connected one. */
export function fallbackService(connected: readonly ServiceName[], preferred: ServiceName | null | undefined): ServiceName | undefined {
  return connected.find((service) => service === preferred) ?? connected[0];
}
