/** Comparing song titles and artists as different services write them. */

import { normalise } from "./deduplicate.js";

/**
 * A trailing featured-artist credit in a title: "(feat. X)", "[with X]",
 * " - feat. X". Spotify keeps these in the title; Qobuz in the version.
 */
const FEATURING =
  /\s*[([]\s*(?:feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]|\s+-\s+(?:feat\.?|ft\.?|featuring)\s.*$/gi;

export function withoutFeaturing(title: string): string {
  const stripped = title.replace(FEATURING, "").trim();
  return stripped.length > 0 ? stripped : title;
}

/** Normalised forms a title may be compared by: as given, and without "feat.". */
export function titleKeys(title: string): string[] {
  const keys = [normalise(title), normalise(withoutFeaturing(title))];
  return keys.filter((key, index) => key.length > 0 && keys.indexOf(key) === index);
}

export function tokens(text: string): string[] {
  return normalise(text)
    .split(" ")
    .filter((token) => token.length > 0);
}

/** True when either token list is a subset of the other (catches band prefixes). */
export function tokensOverlap(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const setA = new Set(a);
  const setB = new Set(b);
  return a.every((t) => setB.has(t)) || b.every((t) => setA.has(t));
}

/** A title without its version label: "Roads (Live)" and "Roads - Live" are "Roads". */
export function baseTitle(title: string): string {
  const base = withoutFeaturing(title)
    .replace(/\s*[([][^)\]]*[)\]]\s*$/g, "")
    .replace(/\s+-\s+[^-]*$/, "")
    .trim();
  return normalise(base.length > 0 ? base : title);
}

const TAKE_WORDS = ["live", "remix", "mix", "acoustic", "demo", "karaoke", "instrumental", "edit"];

/**
 * The words of a title that mark a different take (live, remix, mix, acoustic,
 * demo, karaoke, instrumental, edit), in order. Only what {@link baseTitle}
 * strips is looked at: bracketed text and what follows a " - ". A word in the
 * name itself ("Live Forever") is not a label.
 */
export function takeWords(title: string): string[] {
  const labels = [
    ...[...title.matchAll(/[([]([^)\]]*)[)\]]/g)].map((m) => m[1] ?? ""),
    ...title.split(" - ").slice(1),
  ];
  const found: string[] = [];
  for (const word of labels.join(" ").toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (TAKE_WORDS.includes(word) && !found.includes(word)) found.push(word);
  }
  return found;
}
