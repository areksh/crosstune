/**
 * The CLI's suggest-songs source: the one chosen answers alone, and when it is
 * off the error says how to turn it on.
 */

import type { SimilarSongs } from "../sources/capabilities.js";
import { SOURCE_LABELS } from "../sources/names.js";
import type { SuggestFrom } from "../settings/model.js";

const TURN_ON: Record<SuggestFrom, string> = {
  lastfm: "crosstune settings lastfm <username> <api-key>",
  listenbrainz: "crosstune settings listenbrainz on",
};

/** @throws {Error} when the chosen source is off, saying how to turn it on. */
export function suggestClient(from: SuggestFrom, similarSongs: (name: SuggestFrom) => SimilarSongs | undefined): SimilarSongs {
  const client = similarSongs(from);
  if (client === undefined) throw new Error(`${SOURCE_LABELS[from]} is off. Turn it on with: ${TURN_ON[from]}`);
  return client;
}
