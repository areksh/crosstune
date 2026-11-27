/**
 * What the managed form's smart fields can show of a job's rules, and the rest.
 * The fields take at most one rule of each flat kind; every other rule (groups,
 * `in` and `not-in`, an `artists` rule with `include`, a second rule of a kind
 * a field already shows)
 * is kept in the Advanced box as JSON, so an edit never drops a rule the form
 * cannot show. Types only from the model: the page bundle cannot reach its
 * values. The server validates what is sent.
 */

import type { ArtistRef, SmartRule } from "../jobs/model.js";

/** The flat rules the form's fields hold; empty or absent means no rule. */
export interface FlatRules {
  quality?: "hires" | "cd";
  favouritedWithin?: number;
  decades: string[];
  genres: string[];
  minSeconds?: number;
  maxSeconds?: number;
  explicit?: "only" | "none";
  releasedWithin?: number;
  addedWithin?: number;
  titleTerms: string[];
  albumTerms: string[];
  /** The artists of the first `artists` rule that only excludes ("Leave out artists"). */
  excludeArtists: ArtistRef[];
}

export const ADVANCED_ERROR = "Advanced rules must be a list of rules, as JSON.";

/** The fields' values for the rules they can show, and the rules left for the Advanced box. */
export function splitRules(rules: readonly SmartRule[]): { flat: FlatRules; advanced: SmartRule[] } {
  const flat: FlatRules = { decades: [], genres: [], titleTerms: [], albumTerms: [], excludeArtists: [] };
  const advanced: SmartRule[] = [];
  const shown = new Set<string>();
  for (const rule of rules) {
    if (shown.has(rule.type)) {
      advanced.push(rule);
      continue;
    }
    switch (rule.type) {
      case "quality":
        flat.quality = rule.quality;
        break;
      case "favourited-within":
        flat.favouritedWithin = rule.days;
        break;
      case "decades":
        flat.decades = [...rule.decades];
        break;
      case "genres":
        flat.genres = [...rule.genres];
        break;
      case "duration":
        if (rule.minSeconds !== undefined) {
          flat.minSeconds = rule.minSeconds;
        }
        if (rule.maxSeconds !== undefined) {
          flat.maxSeconds = rule.maxSeconds;
        }
        break;
      case "explicit":
        flat.explicit = rule.explicit;
        break;
      case "released-within":
        flat.releasedWithin = rule.days;
        break;
      case "added-within":
        flat.addedWithin = rule.days;
        break;
      case "artists":
        if (rule.include !== undefined || rule.exclude === undefined) {
          advanced.push(rule);
          continue;
        }
        flat.excludeArtists = [...rule.exclude];
        break;
      case "title":
        flat.titleTerms = [...rule.terms];
        break;
      case "album":
        flat.albumTerms = [...rule.terms];
        break;
      default:
        advanced.push(rule);
        continue;
    }
    shown.add(rule.type);
  }
  return { flat, advanced };
}

/** The Advanced box's text for these rules: indented JSON, or empty for none. */
export function advancedText(advanced: readonly SmartRule[]): string {
  return advanced.length === 0 ? "" : JSON.stringify(advanced, null, 2);
}

/**
 * The rules the form stands for: the fields' (flat ones first), then the
 * Advanced box's. A blank box adds none.
 *
 * @throws {Error} with the message to show when the box is not a list of rules as JSON.
 */
export function joinRules(flat: FlatRules, advancedJson: string): SmartRule[] {
  const rules: SmartRule[] = [];
  if (flat.quality !== undefined) {
    rules.push({ type: "quality", quality: flat.quality });
  }
  if (flat.favouritedWithin !== undefined) {
    rules.push({ type: "favourited-within", days: flat.favouritedWithin });
  }
  if (flat.decades.length > 0) {
    rules.push({ type: "decades", decades: flat.decades });
  }
  if (flat.genres.length > 0) {
    rules.push({ type: "genres", genres: flat.genres });
  }
  if (flat.minSeconds !== undefined || flat.maxSeconds !== undefined) {
    rules.push({
      type: "duration",
      ...(flat.minSeconds !== undefined && { minSeconds: flat.minSeconds }),
      ...(flat.maxSeconds !== undefined && { maxSeconds: flat.maxSeconds }),
    });
  }
  if (flat.explicit !== undefined) {
    rules.push({ type: "explicit", explicit: flat.explicit });
  }
  if (flat.releasedWithin !== undefined) {
    rules.push({ type: "released-within", days: flat.releasedWithin });
  }
  if (flat.addedWithin !== undefined) {
    rules.push({ type: "added-within", days: flat.addedWithin });
  }
  if (flat.titleTerms.length > 0) {
    rules.push({ type: "title", terms: flat.titleTerms });
  }
  if (flat.albumTerms.length > 0) {
    rules.push({ type: "album", terms: flat.albumTerms });
  }
  if (flat.excludeArtists.length > 0) {
    rules.push({ type: "artists", exclude: flat.excludeArtists });
  }
  if (advancedJson.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(advancedJson);
    } catch {
      throw new Error(ADVANCED_ERROR);
    }
    if (!Array.isArray(parsed) || !parsed.every((rule) => typeof rule === "object" && rule !== null && !Array.isArray(rule))) {
      throw new Error(ADVANCED_ERROR);
    }
    rules.push(...(parsed as SmartRule[]));
  }
  return rules;
}

/**
 * A server error naming a place in the joined rules (`rules[k]`), said by the
 * Advanced box's own numbering when it is one of the box's rules: the form
 * sends `flatCount` flat rules first. Other messages are left alone.
 */
export function advancedPlace(message: string, flatCount: number): string {
  const found = /^rules\[(\d+)\]/.exec(message);
  const place = found?.[1] === undefined ? undefined : Number(found[1]);
  return place === undefined || place < flatCount
    ? message
    : `Advanced rules[${place - flatCount}]${message.slice(found?.[0].length ?? 0)}`;
}
