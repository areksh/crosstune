/**
 * The "Similar songs from" select on Suggest songs: Last.fm or ListenBrainz.
 * Options and the chosen value are set at once; an off source is marked but
 * stays choosable, because the page's hint then says to turn it on. The page
 * fills it from the saved default until the person chooses another.
 */

import { isSuggestFrom, SUGGEST_SOURCES, type SuggestFrom } from "../../settings/model.js";
import { SOURCE_LABELS } from "../../sources/names.js";
import { suggestOptionText } from "../../ui/sources.js";
import { SOURCES_CHANGED, sourceOn } from "./source-settings.js";

const filled = new Set<HTMLSelectElement>();

/** Fill `select` with the sources that can suggest songs, `chosen` selected. */
export function fillSuggestFrom(select: HTMLSelectElement, chosen: SuggestFrom): void {
  select.replaceChildren(...SUGGEST_SOURCES.map((value) => new Option(SOURCE_LABELS[value], value)));
  select.value = chosen;
  if (filled.size === 0) {
    window.addEventListener(SOURCES_CHANGED, () => filled.forEach((one) => void mark(one)));
  }
  filled.add(select);
  void mark(select);
}

async function mark(select: HTMLSelectElement): Promise<void> {
  for (const option of select.options) {
    if (isSuggestFrom(option.value)) {
      option.text = suggestOptionText(option.value, await sourceOn(option.value));
    }
  }
}

/** The chosen source, or undefined while the select holds none (not filled yet): never a made-up one. */
export function chosenSuggestFrom(select: HTMLSelectElement): SuggestFrom | undefined {
  return isSuggestFrom(select.value) ? select.value : undefined;
}
