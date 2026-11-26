/**
 * The never-list: artists and title/album terms the user never wants added to
 * a playlist. Pure helpers over the stored lists; the terms use the same forms
 * as {@link ./track-filter.ts} (plain, or `/regex/`).
 */

import {
  artistExclusion,
  compileArtistTerm,
  compileTerm,
  compileTrackFilter,
  normaliseArtistName,
  type TrackFilterSpec,
} from "./track-filter.js";

export interface NeverList {
  artists: string[];
  tracks: string[];
  albums: string[];
}

export type NeverKind = keyof NeverList;

export const EMPTY_NEVER: NeverList = { artists: [], tracks: [], albums: [] };

/** How many terms the list holds in all. */
export function neverCount(never: NeverList): number {
  return never.artists.length + never.tracks.length + never.albums.length;
}

/** The list as a filter spec (no discs), ready for `withStanding`. */
export function neverSpec(never: NeverList): TrackFilterSpec {
  return {
    excludeArtists: never.artists,
    excludeTracks: never.tracks,
    excludeAlbums: never.albums,
  };
}

/**
 * The term that excludes exactly this artist name: the name itself, or, when
 * it would be read as a `/pattern/`, an anchored, escaped pattern.
 */
export function artistTerm(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("/") && trimmed.endsWith("/")) {
    return `/^${trimmed.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$/`;
  }
  return trimmed;
}

function isPattern(term: string): boolean {
  return term.length >= 2 && term.startsWith("/") && term.endsWith("/");
}

/** Whether two trimmed terms of this kind are the same term. */
function sameTerm(kind: NeverKind, a: string, b: string): boolean {
  if (isPattern(a) || isPattern(b)) {
    return a === b;
  }
  return kind === "artists"
    ? normaliseArtistName(a) === normaliseArtistName(b)
    : a.toLowerCase() === b.toLowerCase();
}

function validate(kind: NeverKind, term: string): void {
  if (kind === "artists") {
    compileArtistTerm(term);
  } else {
    compileTerm(term);
  }
}

/**
 * Add terms to one list, trimmed, skipping blanks and terms already there (or
 * repeated in `terms`). Returns a new list; the one given is not changed.
 *
 * @throws {Error} if a term is an invalid `/regex/`.
 */
export function addToNever(
  never: NeverList,
  kind: NeverKind,
  terms: readonly string[],
): { never: NeverList; added: string[] } {
  const list = [...never[kind]];
  const added: string[] = [];
  for (const raw of terms) {
    const term = raw.trim();
    if (term.length === 0 || list.some((have) => sameTerm(kind, have, term))) {
      continue;
    }
    validate(kind, term);
    list.push(term);
    added.push(term);
  }
  return { never: { ...never, [kind]: list }, added };
}

/** Remove terms from one list; `removed` holds the stored spellings that went. */
export function removeFromNever(
  never: NeverList,
  kind: NeverKind,
  terms: readonly string[],
): { never: NeverList; removed: string[] } {
  const wanted = terms.map((term) => term.trim()).filter((term) => term.length > 0);
  const removed: string[] = [];
  const kept: string[] = [];
  for (const have of never[kind]) {
    (wanted.some((term) => sameTerm(kind, have, term)) ? removed : kept).push(have);
  }
  return { never: { ...never, [kind]: kept }, removed };
}

/** The names (once each, in order) that no artist term on the list excludes. */
export function artistsNotOnNever(never: NeverList, names: readonly string[]): string[] {
  const filter = compileTrackFilter(neverSpec(never));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const key = normaliseArtistName(name);
    if (seen.has(key) || artistExclusion(name, filter) !== undefined) {
      continue;
    }
    seen.add(key);
    out.push(name);
  }
  return out;
}
