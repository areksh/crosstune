/**
 * Settings' Last.fm section: turn it on with a username and API key (checked
 * with Last.fm before they are saved), check it, empty its cache, turn it off.
 * The key is only ever sent, never read back: the server returns the last
 * four characters. `lastfmOn` tells other views whether it is on.
 */

import type { PublicLastfm } from "../../lastfm/settings.js";
import { api } from "../api.js";
import { el, showError } from "../dom.js";
import { VIEW_SHOWN } from "../route-state.js";

/** Sent on `window` when Last.fm is turned on or off here, so views showing whether it is on can say so again. */
export const LASTFM_CHANGED = "crosstune:lastfm-changed";

/** The answer for this page load; undefined until asked, reset by a save or turning off. */
let known: Promise<PublicLastfm> | undefined;

function read(): Promise<PublicLastfm> {
  known ??= api<PublicLastfm>("GET", "/api/lastfm", undefined, "all").catch((error: unknown) => {
    known = undefined;
    throw error;
  });
  return known;
}

/** Whether Last.fm is turned on; false when it cannot be read. Cached per page load. */
export async function lastfmOn(): Promise<boolean> {
  try {
    return (await read()).on;
  } catch {
    return false;
  }
}

function render(state: PublicLastfm): void {
  el("lastfm-off").hidden = state.on;
  el("lastfm-on").hidden = !state.on;
  el("lastfm-state").textContent = state.on ? `On as ${state.username ?? ""} (key ...${state.keyEnds ?? ""})` : "";
}

function setBusy(busy: boolean): void {
  for (const id of ["lastfm-save", "lastfm-check", "lastfm-clear", "lastfm-turn-off"]) {
    el<HTMLButtonElement>(id).disabled = busy;
  }
}

async function run(work: () => Promise<void>): Promise<void> {
  showError(el("lastfm-error"), undefined);
  showError(el("lastfm-result"), undefined);
  setBusy(true);
  try {
    await work();
  } catch (error) {
    showError(el("lastfm-error"), (error as Error).message);
  } finally {
    setBusy(false);
  }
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
    known = undefined;
    render(saved);
    window.dispatchEvent(new Event(LASTFM_CHANGED));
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
    known = undefined;
    render(state);
    window.dispatchEvent(new Event(LASTFM_CHANGED));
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
