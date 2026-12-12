/**
 * Settings' preference areas: Web UI, Schedules, What is kept and Advanced.
 * Each area reads and writes its own group through /api/preferences, with
 * Save and Reset. A save that would keep snapshots or the run log for fewer
 * days is answered 409 with the sentence to show; "Remove them" sends it
 * again with `confirm`, "Cancel" writes nothing. What each field is and how a
 * form becomes a change is in src/ui/preferences-form.ts.
 */

import { api } from "../api.js";
import { el, showError } from "../dom.js";
import { openDialog } from "../dialog.js";
import { VIEW_SHOWN } from "../route-state.js";
import type { Preferences, PreferenceGroup } from "../../settings/preferences.js";
import { AREAS, CEILINGS, changeFromForm, defaultText, PLAYER_QUALITIES, restartNote, WEEKDAYS, type FieldSpec } from "../../ui/preferences-form.js";
import { runSection } from "./source-settings.js";

interface PreferencesView {
  values: Preferences;
  defaults: Preferences;
  labels: Record<PreferenceGroup, Record<string, string>>;
  restartNeeded?: string[];
}

const BUTTONS = (group: PreferenceGroup): string[] => [`pref-${group}-save`, `pref-${group}-reset`];
const controlId = (group: string, name: string): string => `pref-${group}-${name}`;

function control(group: PreferenceGroup, field: FieldSpec): HTMLInputElement | HTMLSelectElement {
  const id = controlId(group, field.name);
  if (field.kind === "weekday") {
    const select = document.createElement("select");
    select.append(...WEEKDAYS.map((day) => new Option(day.name, String(day.value))));
    select.id = id;
    return select;
  }
  if (field.kind === "ceiling") {
    const select = document.createElement("select");
    select.append(...CEILINGS.map((one) => new Option(one.replace("/", " bit / ") + " kHz", one)));
    select.id = id;
    return select;
  }
  if (field.kind === "quality") {
    const select = document.createElement("select");
    select.append(...PLAYER_QUALITIES.map((one) => new Option(one === "mp3" ? "MP3 320" : `FLAC ${one} kHz`, one)));
    select.id = id;
    return select;
  }
  const input = document.createElement("input");
  input.id = id;
  input.autocomplete = "off";
  if (field.kind === "bool") {
    input.type = "checkbox";
  } else if (field.kind === "time") {
    input.type = "time";
  } else {
    input.type = "text";
    input.inputMode = "numeric";
  }
  return input;
}

/** Build each area's rows once, then fill them on every render. */
function build(view: PreferencesView): void {
  for (const { group, fields } of AREAS) {
    const grid = el(`pref-${group}-fields`);
    if (grid.childElementCount > 0) {
      continue;
    }
    for (const field of fields) {
      const label = document.createElement("label");
      label.htmlFor = controlId(group, field.name);
      label.textContent = view.labels[group][field.name] ?? field.name;
      const hint = document.createElement("span");
      hint.className = "hint";
      hint.id = `${controlId(group, field.name)}-default`;
      grid.append(label, control(group, field), hint);
    }
  }
}

function render(view: PreferencesView): void {
  build(view);
  for (const { group, fields } of AREAS) {
    for (const field of fields) {
      const node = el<HTMLInputElement | HTMLSelectElement>(controlId(group, field.name));
      const value: unknown = (view.values[group] as unknown as Record<string, unknown>)[field.name];
      const standard: unknown = (view.defaults[group] as unknown as Record<string, unknown>)[field.name];
      if (node instanceof HTMLInputElement && node.type === "checkbox") {
        node.checked = value === true;
      } else {
        node.value = String(value);
      }
      el(`${controlId(group, field.name)}-default`).textContent = value === standard ? "" : `default ${defaultText(field.kind, standard)}`;
    }
  }
  const note = el("pref-ui-note");
  const text = restartNote(view.restartNeeded);
  note.textContent = text ?? "";
  note.hidden = text === undefined;
}

function formOf(group: PreferenceGroup): Record<string, string | boolean> {
  const raw: Record<string, string | boolean> = {};
  for (const field of AREAS.find((area) => area.group === group)!.fields) {
    const node = el<HTMLInputElement | HTMLSelectElement>(controlId(group, field.name));
    raw[field.name] = node instanceof HTMLInputElement && node.type === "checkbox" ? node.checked : node.value;
  }
  return raw;
}

/** Send a write; on the 409 for a shortening, ask with the server's own sentence and send again with `confirm`. Undefined when cancelled. */
async function write(method: "PUT" | "POST", path: string, body: Record<string, unknown>): Promise<PreferencesView | undefined> {
  try {
    return await api<PreferencesView>(method, path, body, "all");
  } catch (error) {
    if ((error as { status?: number }).status !== 409) {
      throw error;
    }
    const confirmed = await openDialog({ title: "Remove older copies?", body: [(error as Error).message], confirm: "Remove them", cancel: "Cancel", danger: true });
    return confirmed ? api<PreferencesView>(method, path, { ...body, confirm: true }, "all") : undefined;
  }
}

function onSave(group: PreferenceGroup): Promise<void> {
  return runSection(`pref-${group}`, BUTTONS(group), async () => {
    const view = await write("PUT", "/api/preferences", { change: changeFromForm(group, formOf(group)) });
    if (view !== undefined) {
      render(view);
      showError(el(`pref-${group}-result`), "Saved.");
    }
  });
}

function onReset(group: PreferenceGroup): Promise<void> {
  return runSection(`pref-${group}`, BUTTONS(group), async () => {
    const view = await write("POST", "/api/preferences/reset", { group });
    if (view !== undefined) {
      render(view);
      showError(el(`pref-${group}-result`), "Back to the defaults.");
    }
  });
}

async function refresh(): Promise<void> {
  try {
    render(await api<PreferencesView>("GET", "/api/preferences", undefined, "all"));
  } catch (error) {
    showError(el("pref-ui-error"), (error as Error).message);
  }
}

/** Wire up the preference areas. Call once on load. */
export function initPreferencesSettings(): void {
  for (const { group } of AREAS) {
    el(`pref-${group}-save`).addEventListener("click", () => void onSave(group));
    el(`pref-${group}-reset`).addEventListener("click", () => void onReset(group));
  }
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "accounts") {
      void refresh();
    }
  });
}
