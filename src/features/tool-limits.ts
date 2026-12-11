/**
 * The ranges and built-in values of the numbers a person may save as defaults
 * (ADR-0018), in one place with no imports of its own: the tools use them, and
 * so do the settings model and the web page, which must not take a tool in.
 */

import type { ReleaseType } from "../services/releases.js";

/** Songs suggest-songs looks for. */
export const SUGGEST_COUNT = { min: 1, max: 100, fallback: 25 } as const;

/** How many of a playlist's songs suggest-songs asks about. */
export const SEED_CAPS = [50, 100, 250, 500, "all"] as const;
export type SeedCap = (typeof SEED_CAPS)[number];
export const DEFAULT_SEED_CAP: SeedCap = 100;

/** Top tracks taken per artist: the range the page and the saved default accept, and the built-in count. */
export const TRACKS_PER_ARTIST = { min: 1, max: 100, fallback: 10 } as const;

/** By default: albums, and EPs and singles (live albums and compilations off). */
export const DEFAULT_NEW_RELEASE_INCLUDE: readonly ReleaseType[] = ["album", "ep-single"];

/** The default window: releases from the last 30 days. */
export const DEFAULT_WINDOW_DAYS = 30;

/** The most days back a saved new-releases window may reach. */
export const MAX_WINDOW_DAYS = 365;

/** The sizes a discovery job takes: the ranges and the built-in values. */
export const DISCOVERY_LIMITS = {
  artistsPerRotation: { min: 1, max: 50, fallback: 10 },
  tracksPerArtist: { min: 1, max: 10, fallback: 3 },
} as const;
