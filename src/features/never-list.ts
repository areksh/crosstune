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

/** Whether a trimmed term is a `/pattern/` (as compileArtistTerm reads it: two characters at least, slashes at both ends). */
export function isPattern(term: string): boolean {
  return term.length >= 2 && term.startsWith("/") && term.endsWith("/");
}

/**
 * What two trimmed terms of this kind share exactly when they are the same
 * term: a pattern only itself, a name ignoring case, accents and spacing, a
 * title or album term ignoring case.
 */
export function termKey(kind: NeverKind, term: string): string {
  if (isPattern(term)) {
    return `p${term}`;
  }
  return `n${kind === "artists" ? normaliseArtistName(term) : term.toLowerCase()}`;
}

/** Whether two trimmed terms of this kind are the same term. */
function sameTerm(kind: NeverKind, a: string, b: string): boolean {
  return termKey(kind, a) === termKey(kind, b);
}

/**
 * Check a trimmed term (only a `/regex/` can be wrong, so only one is
 * compiled: compiling a plain title term is slow enough to tell at 2000).
 *
 * @throws {Error} if the term is empty or an invalid `/regex/`.
 */
export function validateNeverTerm(kind: NeverKind, term: string): void {
  if (term.length > 0 && !isPattern(term)) {
    return;
  }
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
  const have = new Set(list.map((term) => termKey(kind, term)));
  const added: string[] = [];
  for (const raw of terms) {
    const term = raw.trim();
    const key = termKey(kind, term);
    if (term.length === 0 || have.has(key)) {
      continue;
    }
    validateNeverTerm(kind, term);
    have.add(key);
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

/** Artists whose songs were removed: their names, and the `/pattern/` lines that matched them, as typed. */
export interface RemovedArtists {
  names: string[];
  patterns: string[];
}

/** Of `removed`, the names no artist term on the list excludes, and the patterns not on it yet (the same text). */
export function removedNotOnNever(never: NeverList, removed: RemovedArtists): RemovedArtists {
  const listed = new Set(never.artists);
  return {
    names: artistsNotOnNever(never, removed.names),
    patterns: removed.patterns.filter((pattern) => !listed.has(pattern)),
  };
}

/** The artist terms that put `removed` on the list: each name's {@link artistTerm}, then each pattern as it is. */
export function removedTerms(removed: RemovedArtists): string[] {
  return [...removed.names.map(artistTerm), ...removed.patterns];
}
