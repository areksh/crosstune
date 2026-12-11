/**
 * The "Similar artists from" select (Settings > Defaults, and the Similar
 * artists form): where similar artists come from. The options and the chosen
 * value are set at once, so a Save or a Find pressed straight away reads what
 * was saved; only then, once the page knows whether Last.fm and ListenBrainz are on, a source
 * that cannot be used is marked and disabled, and again whenever a source is
 * turned on or off in Settings. The one chosen (or saved) stays choosable, so
 * showing it never changes it.
 */

import { isSimilarFrom, SIMILAR_LABELS, SIMILAR_SOURCES, type SimilarFrom } from "../../settings/model.js";
import type { ServiceName } from "../../services/names.js";
import { connectedServices } from "../service.js";
import { similarMark, similarOptionText } from "../../ui/sources.js";
import { SOURCES_CHANGED, sourceOn } from "./source-settings.js";

/** Every select filled so far: marked again when Last.fm is turned on or off. */
const filled = new Set<HTMLSelectElement>();

/** Fill `select` with every source, `chosen` selected. */
export function fillSimilarFrom(select: HTMLSelectElement, chosen: SimilarFrom): void {
  select.replaceChildren(
    ...SIMILAR_SOURCES.map((value) => new Option(value === "service" ? "The service the tool runs on" : SIMILAR_LABELS[value], value)),
  );
  select.value = chosen;
  if (filled.size === 0) {
    window.addEventListener(SOURCES_CHANGED, () => filled.forEach((one) => void markUnusable(one)));
  }
  filled.add(select);
  void markUnusable(select);
}

async function markUnusable(select: HTMLSelectElement): Promise<void> {
  const on = { lastfm: await sourceOn("lastfm"), listenbrainz: await sourceOn("listenbrainz") };
  const connected: readonly ServiceName[] = connectedServices();
  for (const option of select.options) {
    const value = option.value;
    if (!isSimilarFrom(value) || value === "service") {
      continue;
    }
    const reason = similarMark(value, on, connected);
    option.text = similarOptionText(value, reason);
    option.disabled = reason !== "" && value !== select.value;
  }
}

/** The chosen source, or undefined while the select holds none (not filled yet): never a made-up one. */
export function chosenSimilarFrom(select: HTMLSelectElement): SimilarFrom | undefined {
  return isSimilarFrom(select.value) ? select.value : undefined;
}
