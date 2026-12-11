/**
 * Settings' MusicBrainz section: turn it on (no account, nothing to enter),
 * check it, empty its cache, turn it off.
 */

import type { PublicMusicbrainz } from "../../musicbrainz/settings.js";
import { api } from "../api.js";
import { el, showError } from "../dom.js";
import { VIEW_SHOWN } from "../route-state.js";
import { announceSourcesChanged, forgetSource, readSource, runSection } from "./source-settings.js";

const BUTTONS = ["musicbrainz-save", "musicbrainz-check", "musicbrainz-clear", "musicbrainz-turn-off"];

function render(state: PublicMusicbrainz): void {
  el("musicbrainz-off").hidden = state.on;
  el("musicbrainz-on").hidden = !state.on;
}

function run(work: () => Promise<void>): Promise<void> {
  return runSection("musicbrainz", BUTTONS, work);
}

async function refresh(): Promise<void> {
  try {
    render(await readSource<PublicMusicbrainz>("musicbrainz"));
  } catch (error) {
    showError(el("musicbrainz-error"), (error as Error).message);
  }
}

function onSave(): Promise<void> {
  return run(async () => {
    const saved = await api<PublicMusicbrainz>("PUT", "/api/musicbrainz", {}, "all");
    forgetSource("musicbrainz");
    render(saved);
    announceSourcesChanged();
    showError(el("musicbrainz-result"), "Turned on.");
  });
}

function onCheck(): Promise<void> {
  return run(async () => {
    await api("POST", "/api/musicbrainz/check", undefined, "all");
    showError(el("musicbrainz-result"), "MusicBrainz answers.");
  });
}

function onClear(): Promise<void> {
  return run(async () => {
    await api("POST", "/api/musicbrainz/clear-cache", undefined, "all");
    showError(el("musicbrainz-result"), "MusicBrainz cache cleared.");
  });
}

function onOff(): Promise<void> {
  return run(async () => {
    const state = await api<PublicMusicbrainz>("POST", "/api/musicbrainz/off", undefined, "all");
    forgetSource("musicbrainz");
    render(state);
    announceSourcesChanged();
    showError(el("musicbrainz-result"), "Turned off, and the MusicBrainz cache removed.");
  });
}

/** Wire up the MusicBrainz section. Call once on load. */
export function initMusicbrainzSettings(): void {
  el("musicbrainz-save").addEventListener("click", () => void onSave());
  el("musicbrainz-check").addEventListener("click", () => void onCheck());
  el("musicbrainz-clear").addEventListener("click", () => void onClear());
  el("musicbrainz-turn-off").addEventListener("click", () => void onOff());
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "accounts") {
      void refresh();
    }
  });
}
