/**
 * Settings' Last.fm section: turn it on with a username and API key (checked
 * with Last.fm before they are saved), check it, empty its cache, turn it off.
 * The key is only ever sent, never read back: the server returns the last
 * four characters. `sourceOn("lastfm")` (source-settings.ts) tells other views whether it is on.
 */

import type { PublicLastfm } from "../../lastfm/settings.js";
import { api } from "../api.js";
import { el, showError } from "../dom.js";
import { VIEW_SHOWN } from "../route-state.js";
import { announceSourcesChanged, forgetSource, readSource, runSection } from "./source-settings.js";

function render(state: PublicLastfm): void {
  el("lastfm-off").hidden = state.on;
  el("lastfm-on").hidden = !state.on;
  el("lastfm-state").textContent = state.on ? `On as ${state.username ?? ""} (key ...${state.keyEnds ?? ""})` : "";
}

const BUTTONS = ["lastfm-save", "lastfm-check", "lastfm-clear", "lastfm-turn-off"];

function run(work: () => Promise<void>): Promise<void> {
  return runSection("lastfm", BUTTONS, work);
}

function read(): Promise<PublicLastfm> {
  return readSource<PublicLastfm>("lastfm");
}

async function refresh(): Promise<void> {
  try {
    render(await read());
  } catch (error) {
    showError(el("lastfm-error"), (error as Error).message);
  }
}

function onSave(): Promise<void> {
  return run(async () => {
    const username = el<HTMLInputElement>("lastfm-username").value.trim();
    const key = el<HTMLInputElement>("lastfm-key");
    const saved = await api<PublicLastfm & { playcount: number }>("PUT", "/api/lastfm", { username, apiKey: key.value.trim() }, "all");
    key.value = "";
    forgetSource("lastfm");
    render(saved);
    announceSourcesChanged();
    showError(el("lastfm-result"), `Turned on. ${saved.playcount.toLocaleString()} plays on ${saved.username ?? "this account"}.`);
  });
}

function onCheck(): Promise<void> {
  return run(async () => {
    const checked = await api<{ username: string; playcount: number }>("POST", "/api/lastfm/check", undefined, "all");
    showError(el("lastfm-result"), `Last.fm answers: ${checked.playcount.toLocaleString()} plays on ${checked.username}.`);
  });
}

function onClear(): Promise<void> {
  return run(async () => {
    await api("POST", "/api/lastfm/clear-cache", undefined, "all");
    showError(el("lastfm-result"), "Last.fm cache cleared.");
  });
}

function onOff(): Promise<void> {
  return run(async () => {
    const state = await api<PublicLastfm>("POST", "/api/lastfm/off", undefined, "all");
    forgetSource("lastfm");
    render(state);
    announceSourcesChanged();
    showError(el("lastfm-result"), "Turned off, and the Last.fm cache removed.");
  });
}

/** Wire up the Last.fm section. Call once on load. */
export function initLastfmSettings(): void {
  el("lastfm-save").addEventListener("click", () => void onSave());
  el("lastfm-check").addEventListener("click", () => void onCheck());
  el("lastfm-clear").addEventListener("click", () => void onClear());
  el("lastfm-turn-off").addEventListener("click", () => void onOff());
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "accounts") {
      void refresh();
    }
  });
}
