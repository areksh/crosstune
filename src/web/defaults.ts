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

import {
  CREATED_PUBLIC_FIELD,
  fieldValues,
  FIT_FIELDS,
  fitOptions,
  KEEP_FIELDS,
  mayFill,
  PUBLIC_FIELDS,
  RELEASES_INCLUDE_FIELDS,
  RELEASES_SINCE_FIELD,
  VALUE_FIELDS,
} from "../ui/defaults.js";
import { onSettingsLoaded, settings } from "./never.js";

type Field = HTMLInputElement | HTMLSelectElement;

/** What each field held when the page was served. */
const initial = new Map<Field, string | boolean>();

function fields(): Field[] {
  const ids = [
    ...PUBLIC_FIELDS,
    ...FIT_FIELDS,
    KEEP_FIELDS.first,
    KEEP_FIELDS.then,
    ...Object.values(VALUE_FIELDS),
    RELEASES_SINCE_FIELD,
    ...Object.values(RELEASES_INCLUDE_FIELDS),
  ];
  return ids.flatMap((id) => {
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
    const fit = document.getElementById(id) as HTMLSelectElement;
    // Only one length the select does not offer at a time: the one added for an earlier default goes.
    for (const added of [...fit.options].filter((one) => one.dataset["savedLength"] === "1")) {
      if (fit.value === added.value && fit.dataset["touched"] !== "1") {
        fit.value = "";
      }
      if (fit.value !== added.value) {
        added.remove();
      }
    }
    const option = fitOptions(
      [...fit.options].map((one) => one.value),
      defaults.fitMinutes,
    );
    if (option !== undefined) {
      const added = new Option(option.label, option.value);
      added.dataset["savedLength"] = "1";
      fit.append(added);
    }
  }
  const { checked, values, choices } = fieldValues(defaults);
  for (const node of fields()) {
    if (!mayFill(node.id, node.dataset["touched"] === "1")) {
      continue;
    }
    const start = initial.get(node);
    if (node instanceof HTMLInputElement && node.type === "checkbox") {
      // A tick the saved kinds decide (ticked or not), else the public default's, else as served.
      node.checked = choices[node.id] ?? (checked[node.id] === true ? true : start === true);
    } else if (node instanceof HTMLInputElement) {
      // A number or a date: the saved default, or what it held when served.
      const next = values[node.id] ?? start;
      if (typeof next === "string") {
        node.value = next;
      }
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
    // A tick is remembered by its state; a number, a date or a select by its value.
    initial.set(node, node instanceof HTMLInputElement && node.type === "checkbox" ? node.checked : node.value);
    node.addEventListener("change", () => {
      node.dataset["touched"] = "1";
    });
  }
  onSettingsLoaded(applyDefaults);
}
