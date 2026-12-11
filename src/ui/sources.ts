/**
 * Settings' sources on the page, DOM-free: how the ListenBrainz section
 * words its state, and which options a "from" select marks.
 */

import type { ServiceName } from "../services/names.js";
import { SIMILAR_LABELS, type SimilarFrom } from "../settings/model.js";
import { SOURCE_LABELS } from "../sources/names.js";

/** "On, signed in as rj" / "On, no token" (the token's last four characters are shown when there is one). */
export function listenbrainzStateLine(state: { user?: string; tokenEnds?: string }): string {
  if (state.tokenEnds === undefined && state.user === undefined) {
    return "On, no token";
  }
  const who = state.user !== undefined ? `On, signed in as ${state.user}` : "On, token saved";
  return state.tokenEnds !== undefined ? `${who} (token ...${state.tokenEnds})` : who;
}

/** The text after a source's name in the "Similar artists from" select: "", " (off)" or " (not connected)". */
export function similarMark(
  value: Exclude<SimilarFrom, "service">,
  on: Readonly<Record<"lastfm" | "listenbrainz", boolean>>,
  connected: readonly ServiceName[],
): string {
  if (value === "lastfm" || value === "listenbrainz") {
    return on[value] ? "" : " (off)";
  }
  return connected.includes(value) ? "" : " (not connected)";
}

/** An option's text in that select. */
export function similarOptionText(value: Exclude<SimilarFrom, "service">, mark: string): string {
  return `${SIMILAR_LABELS[value]}${mark}`;
}

/** The text of a "Similar songs from" option: the source's name, marked when it is off. */
export function suggestOptionText(source: "lastfm" | "listenbrainz", on: boolean): string {
  return `${SOURCE_LABELS[source]}${on ? "" : " (off)"}`;
}
