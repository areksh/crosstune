/**
 * The "Similar artists from" select (Settings > Defaults, and the Similar
 * artists form): where similar artists come from. The options and the chosen
 * value are set at once, so a Save or a Find pressed straight away reads what
 * was saved; only then, once the page knows whether Last.fm is on, a source
 * that cannot be used is marked and disabled. The one chosen (or saved) stays
 * choosable, so showing it never changes it.
 */

import { isSimilarFrom, SIMILAR_LABELS, SIMILAR_SOURCES, type SimilarFrom } from "../../settings/model.js";
import type { ServiceName } from "../../services/names.js";
import { connectedServices } from "../service.js";
import { lastfmOn } from "./lastfm-settings.js";

/** Fill `select` with every source, `chosen` selected. */
export function fillSimilarFrom(select: HTMLSelectElement, chosen: SimilarFrom): void {
  select.replaceChildren(
    ...SIMILAR_SOURCES.map((value) => new Option(value === "service" ? "The service the tool runs on" : SIMILAR_LABELS[value], value)),
  );
  select.value = chosen;
  void markUnusable(select);
}

async function markUnusable(select: HTMLSelectElement): Promise<void> {
  const lastfm = await lastfmOn();
  const connected: readonly ServiceName[] = connectedServices();
  for (const option of select.options) {
    const value = option.value;
    if (!isSimilarFrom(value) || value === "service") {
      continue;
    }
    const reason = value === "lastfm" ? (lastfm ? "" : " (off)") : connected.includes(value) ? "" : " (not connected)";
    option.text = `${SIMILAR_LABELS[value]}${reason}`;
    option.disabled = reason !== "" && value !== select.value;
  }
}

/** The chosen source, or undefined while the select holds none (not filled yet): never a made-up one. */
export function chosenSimilarFrom(select: HTMLSelectElement): SimilarFrom | undefined {
  return isSimilarFrom(select.value) ? select.value : undefined;
}
