/**
 * The CLI's similar-artists source: which wrapper (if any) a signed-in
 * service gets for the chosen `from`, and what to say when a chosen fact
 * source is off. The chosen source answers alone: off is the error.
 */

import type { SimilarFrom } from "../settings/model.js";
import type { MusicService } from "../services/service.js";
import { withSimilarSource, type SimilarSources } from "../services/similar-source.js";
import { SOURCE_LABELS } from "../sources/names.js";

const TURN_ON: Record<"lastfm" | "listenbrainz", string> = {
  lastfm: "crosstune settings lastfm <username> <api-key>",
  listenbrainz: "crosstune settings listenbrainz on",
};

/**
 * `signedIn` with similar artists from `from`: a fact source goes through
 * {@link withSimilarSource}; anything else is the service as it is.
 * @throws {Error} when the chosen fact source is off, saying how to turn it on.
 */
export function similarClient(
  signedIn: MusicService,
  from: SimilarFrom,
  flagged: boolean,
  factSource: SimilarSources["factSource"],
): MusicService {
  if (from !== "lastfm" && from !== "listenbrainz") return signedIn;
  if (factSource(from) === undefined) {
    const hint = flagged ? "" : `, or pass --similar-from service for this run (the saved default is ${SOURCE_LABELS[from]})`;
    throw new Error(`${SOURCE_LABELS[from]} is off. Turn it on with: ${TURN_ON[from]}${hint}`);
  }
  return withSimilarSource(signedIn, () => from, { donors: () => [signedIn], factSource });
}
