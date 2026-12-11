/**
 * Settings' ListenBrainz section: turn it on (a token is optional, and is
 * checked with ListenBrainz before it is saved), check it, empty its cache,
 * turn it off. The token is only ever sent, never read back: the server
 * returns its last four characters. Wording is in src/ui/sources.ts.
 */

import type { PublicListenbrainz } from "../../listenbrainz/settings.js";
import { listenbrainzStateLine } from "../../ui/sources.js";
import { api } from "../api.js";
import { el, showError } from "../dom.js";
import { VIEW_SHOWN } from "../route-state.js";
import { announceSourcesChanged, forgetSource, readSource, runSection } from "./source-settings.js";

const BUTTONS = ["listenbrainz-save", "listenbrainz-save-token", "listenbrainz-check", "listenbrainz-clear", "listenbrainz-turn-off"];

function render(state: PublicListenbrainz): void {
  el("listenbrainz-off").hidden = state.on;
  el("listenbrainz-on").hidden = !state.on;
  el("listenbrainz-state").textContent = state.on ? listenbrainzStateLine(state) : "";
}

function run(work: () => Promise<void>): Promise<void> {
  return runSection("listenbrainz", BUTTONS, work);
}

async function refresh(): Promise<void> {
  try {
    render(await readSource<PublicListenbrainz>("listenbrainz"));
  } catch (error) {
    showError(el("listenbrainz-error"), (error as Error).message);
  }
}

function onSave(): Promise<void> {
  return run(async () => {
    const field = el<HTMLInputElement>("listenbrainz-token");
    const token = field.value.trim();
    // Without a token the body is empty: this is only offered while the source is off, so no stored token is overwritten.
    const saved = await api<PublicListenbrainz>("PUT", "/api/listenbrainz", token === "" ? {} : { token }, "all");
    field.value = "";
    forgetSource("listenbrainz");
    render(saved);
    announceSourcesChanged();
    showError(el("listenbrainz-result"), "Turned on.");
  });
}

function onSaveToken(): Promise<void> {
  return run(async () => {
    const field = el<HTMLInputElement>("listenbrainz-new-token");
    const token = field.value.trim();
    if (token === "") {
      showError(el("listenbrainz-error"), "Paste the token from listenbrainz.org/settings.");
      return;
    }
    try {
      // Only ever {token}: an empty body would overwrite the stored token.
      const saved = await api<PublicListenbrainz>("PUT", "/api/listenbrainz", { token }, "all");
      forgetSource("listenbrainz");
      render(saved);
      announceSourcesChanged();
      showError(el("listenbrainz-result"), "Token saved.");
    } finally {
      field.value = "";
    }
  });
}

function onCheck(): Promise<void> {
  return run(async () => {
    const checked = await api<{ user?: string }>("POST", "/api/listenbrainz/check", undefined, "all");
    showError(
      el("listenbrainz-result"),
      checked.user === undefined ? "ListenBrainz answers." : `ListenBrainz answers: signed in as ${checked.user}.`,
    );
  });
}

function onClear(): Promise<void> {
  return run(async () => {
    await api("POST", "/api/listenbrainz/clear-cache", undefined, "all");
    showError(el("listenbrainz-result"), "ListenBrainz cache cleared.");
  });
}

function onOff(): Promise<void> {
  return run(async () => {
    const state = await api<PublicListenbrainz>("POST", "/api/listenbrainz/off", undefined, "all");
    forgetSource("listenbrainz");
    render(state);
    announceSourcesChanged();
    showError(el("listenbrainz-result"), "Turned off, and the ListenBrainz cache removed.");
  });
}

/** Wire up the ListenBrainz section. Call once on load. */
export function initListenbrainzSettings(): void {
  el("listenbrainz-save").addEventListener("click", () => void onSave());
  el("listenbrainz-save-token").addEventListener("click", () => void onSaveToken());
  el("listenbrainz-check").addEventListener("click", () => void onCheck());
  el("listenbrainz-clear").addEventListener("click", () => void onClear());
  el("listenbrainz-turn-off").addEventListener("click", () => void onOff());
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "accounts") {
      void refresh();
    }
  });
}
