/** The words a preview shows beside a track the filters left unticked. */

import type { Exclusion } from "../features/track-filter.js";

/** A short explanation of why a track was excluded. */
export function exclusionLabel(exclusion: Exclusion): string {
  switch (exclusion.kind) {
    case "favourite":
      return "Already in your Favourites";
    case "repeat":
      return `Same song as ${exclusion.of} above`;
    case "disc":
      return `excluded: disc ${exclusion.disc}`;
    case "track":
      return exclusion.standing === true
        ? `on your never-list: title matches "${exclusion.term}"`
        : `excluded: title matches "${exclusion.term}"`;
    case "album":
      return exclusion.standing === true
        ? `on your never-list: album matches "${exclusion.term}"`
        : `excluded: album matches "${exclusion.term}"`;
    case "artist":
      return exclusion.standing === true
        ? `on your never-list: artist "${exclusion.term}"`
        : `excluded: artist matches "${exclusion.term}"`;
  }
}
