/**
 * Settings' never-list: artists, and words in song or album titles, that
 * crosstune never adds when it chooses music, and what to do about it.
 *
 * The boxes are filled when the section is shown and after a save, not on each
 * re-render of the accounts above, so what is being typed is kept.
 */

import type { NeverList } from "../../features/never-list.js";
import { el, showError } from "../dom.js";
import { VIEW_SHOWN } from "../route-state.js";
import { loadSettings, onSettingsLoaded, saveSettings, settings, settingsLoadError, settingsProblems } from "../never.js";

const KINDS = [
  ["artists", "never-artists"],
  ["tracks", "never-tracks"],
  ["albums", "never-albums"],
] as const;

/** Whether the boxes are due a fill from the settings: on showing the view, and after a save. */
let fill = true;

function terms(id: string): string[] {
  return el<HTMLTextAreaElement>(id)
    .value.split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** Show what the settings hold, and what is wrong with reading them. */
function show(): void {
  const loaded = settings();
  showError(el("never-error"), settingsLoadError());
  const problems = el("never-problems");
  problems.replaceChildren();
  for (const text of settingsProblems()) {
    const item = document.createElement("li");
    item.textContent = text;
    problems.appendChild(item);
  }
  problems.hidden = settingsProblems().length === 0;
  el<HTMLButtonElement>("never-save").disabled = loaded === undefined;
  if (loaded === undefined || !fill) {
    return;
  }
  fill = false;
  for (const [kind, id] of KINDS) {
    el<HTMLTextAreaElement>(id).value = loaded.never[kind].join("\n");
  }
  el<HTMLInputElement>("never-managed").checked = loaded.neverInManaged;
  el<HTMLInputElement>("never-offer").checked = loaded.offerNeverAfterRemove;
}

async function onSave(): Promise<void> {
  const save = el<HTMLButtonElement>("never-save");
  const never: NeverList = { artists: terms("never-artists"), tracks: terms("never-tracks"), albums: terms("never-albums") };
  save.disabled = true;
  showError(el("never-error"), undefined);
  showError(el("never-result"), undefined);
  try {
    await saveSettings({
      never,
      neverInManaged: el<HTMLInputElement>("never-managed").checked,
      offerNeverAfterRemove: el<HTMLInputElement>("never-offer").checked,
    });
    fill = true;
    show();
    showError(el("never-result"), "Saved.");
  } catch (error) {
    showError(el("never-error"), (error as Error).message);
  } finally {
    save.disabled = settings() === undefined;
  }
}

/** Wire up the never-list section. Call once on load. */
export function initSettingsView(): void {
  el("never-save").addEventListener("click", () => void onSave());
  onSettingsLoaded(show);
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "accounts") {
      fill = true;
      void loadSettings();
    }
  });
}
