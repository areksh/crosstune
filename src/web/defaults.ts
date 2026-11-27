/**
 * The saved defaults (Settings > Defaults) filled into the tools' forms: the
 * "public" tick boxes, the "Fit to length" selects and the Deduplicator's two
 * selects. What goes where, and whether a field may be filled, is decided in
 * src/ui/defaults.ts; this reads and writes the fields.
 *
 * A field changes only from the state it was served in to the default, and
 * back to that state when the default is cleared; a field the person changed
 * (its `change` event) is left alone from then on.
 */

import { CREATED_PUBLIC_FIELD, fieldValues, FIT_FIELDS, fitOptions, KEEP_FIELDS, mayFill, PUBLIC_FIELDS } from "../ui/defaults.js";
import { onSettingsLoaded, settings } from "./never.js";

type Field = HTMLInputElement | HTMLSelectElement;

/** What each field held when the page was served. */
const initial = new Map<Field, string | boolean>();

function fields(): Field[] {
  return [...PUBLIC_FIELDS, ...FIT_FIELDS, KEEP_FIELDS.first, KEEP_FIELDS.then].flatMap((id) => {
    const node = document.getElementById(id);
    return node instanceof HTMLInputElement || node instanceof HTMLSelectElement ? [node] : [];
  });
}

/** Whether new playlists are to be made public, by default (for a form made in code). */
export function publicDefault(): boolean {
  const defaults = settings()?.defaults;
  return defaults === undefined ? false : (fieldValues(defaults).checked[CREATED_PUBLIC_FIELD] ?? false);
}

/** Put the defaults in the fields the person has not touched. */
export function applyDefaults(): void {
  const defaults = settings()?.defaults;
  if (defaults === undefined) {
    return;
  }
  for (const id of FIT_FIELDS) {
    const option = fitOptions(
      [...(document.getElementById(id) as HTMLSelectElement).options].map((one) => one.value),
      defaults.fitMinutes,
    );
    if (option !== undefined) {
      (document.getElementById(id) as HTMLSelectElement).append(new Option(option.label, option.value));
    }
  }
  const { checked, values } = fieldValues(defaults);
  for (const node of fields()) {
    if (!mayFill(node.id, node.dataset["touched"] === "1")) {
      continue;
    }
    const start = initial.get(node);
    if (node instanceof HTMLInputElement) {
      node.checked = checked[node.id] === true ? true : start === true;
    } else {
      const wanted = values[node.id];
      // A strategy a later version dropped is not an option: the select stays as it is.
      const next = wanted ?? start;
      if (typeof next === "string" && [...node.options].some((option) => option.value === next)) {
        node.value = next;
      }
    }
  }
}

/** Remember the fields' starting state and watch for the person changing one. Call once on load, before the settings are read. */
export function initDefaults(): void {
  for (const node of fields()) {
    initial.set(node, node instanceof HTMLInputElement ? node.checked : node.value);
    node.addEventListener("change", () => {
      node.dataset["touched"] = "1";
    });
  }
  onSettingsLoaded(applyDefaults);
}
