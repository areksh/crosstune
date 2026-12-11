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
import { DISCOVERY_LIMITS } from "../features/tool-limits.js";
import type { Defaults } from "../settings/model.js";
import type { ReleaseType } from "../services/releases.js";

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

/** The number and select fields the tool defaults fill, by the default that fills each. */
export const VALUE_FIELDS = {
  tracksPerArtist: "per-artist",
  suggestCount: "suggest-count",
  suggestSeeds: "suggest-cap",
  discoveryArtists: "managed-discovery-artists",
  discoveryTracksPerArtist: "managed-discovery-tracks",
} as const;

/** New releases' "Released since" date, filled from the saved window in days. */
export const RELEASES_SINCE_FIELD = "releases-since";

/** New releases' "Include" tick boxes, by kind (the page offers no box for "other"). */
export const RELEASES_INCLUDE_FIELDS: Partial<Record<ReleaseType, string>> = {
  album: "releases-include-album",
  "ep-single": "releases-include-ep-single",
  live: "releases-include-live",
  compilation: "releases-include-compilation",
};

/** Fields a form sets itself each time it opens (a new job takes the default, an existing one its own value). */
const FORM_OWNED: readonly string[] = ["managed-public", VALUE_FIELDS.discoveryArtists, VALUE_FIELDS.discoveryTracksPerArtist];

/** The sizes a new discovery job's form opens with: the saved ones, else the built-in ones. */
export function discoverySizes(defaults: Defaults): { artists: number; tracks: number } {
  return { artists: defaults.discoveryArtists ?? DISCOVERY_LIMITS.artistsPerRotation.fallback, tracks: defaults.discoveryTracksPerArtist ?? DISCOVERY_LIMITS.tracksPerArtist.fallback };
}

export interface FieldValues {
  checked: Record<string, boolean>;
  values: Record<string, string>;
  /** Tick boxes a saved default decides outright, ticked or not (only present when it is saved). */
  choices: Record<string, boolean>;
}

/**
 * What the defaults say each field holds. A tick box is on or off with the
 * public default; a select appears only when its default is set.
 */
export function fieldValues(defaults: Defaults, today: Date = new Date()): FieldValues {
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
    // "first-added" as a tie-break is what the "then" select's empty option means (it offers no other).
    values[KEEP_FIELDS.then] = then === undefined || then === "first-added" ? "" : then;
  }
  for (const [key, id] of Object.entries(VALUE_FIELDS) as [keyof typeof VALUE_FIELDS, string][]) {
    const saved = defaults[key];
    if (saved !== null) {
      values[id] = String(saved);
    }
  }
  if (defaults.newReleasesDays !== null) {
    values[RELEASES_SINCE_FIELD] = new Date(today.getTime() - defaults.newReleasesDays * 86_400_000).toISOString().slice(0, 10);
  }
  const choices: Record<string, boolean> = {};
  if (defaults.newReleasesInclude !== null) {
    for (const [kind, id] of Object.entries(RELEASES_INCLUDE_FIELDS) as [ReleaseType, string][]) {
      choices[id] = defaults.newReleasesInclude.includes(kind);
    }
  }
  return { checked, values, choices };
}

/**
 * The keep chain the Settings section saves from its two selects: nothing
 * without a first (the "then" select is then disabled, whatever it holds), and
 * the first alone when "then" is empty or the same.
 */
export function keepToSave(first: string, then: string): string[] {
  if (first === "") {
    return [];
  }
  return then === "" || then === first ? [first] : [first, then];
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

/**
 * What the page stores as its remembered service once the accounts are read:
 * "keep" to leave the store as it is, undefined to empty it, or the service to
 * store. Only a remembered service that can no longer be used is replaced (by
 * the fallback); with nothing remembered nothing is stored, so the saved
 * default service, or the first connected, stands for this load alone.
 */
export function serviceToRemember(
  remembered: ServiceName | "all" | undefined,
  connected: readonly ServiceName[],
  preferred: ServiceName | null,
): ServiceName | "all" | undefined | "keep" {
  if (remembered === undefined) {
    return "keep";
  }
  const usable = remembered === "all" ? connected.length > 1 : connected.includes(remembered);
  return usable ? "keep" : fallbackService(connected, preferred);
}

/**
 * Whether saving a default service forgets the remembered one: when the
 * default changed, so that the next load opens on it; never "all", a choice
 * that is not about one service.
 */
export function forgetOnDefaultChange(
  remembered: ServiceName | "all" | undefined,
  before: ServiceName | null,
  after: ServiceName | null,
): boolean {
  return remembered !== undefined && remembered !== "all" && before !== after;
}
