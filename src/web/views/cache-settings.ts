/**
 * Settings' Cache area (ADR-0023): each kind's time in days (0 is off) with
 * its default, whether playlists' songs are kept while unchanged, the size
 * limit and what is kept now; Save, Reset to defaults, and Clear.
 */

import { api } from "../api.js";
import { el, showError } from "../dom.js";
import { VIEW_SHOWN } from "../route-state.js";
import { runSection } from "./source-settings.js";

interface CacheView {
  kinds: Array<{ kind: string; label: string; days: number; defaultDays: number }>;
  playlists: boolean;
  maxMegabytes: number;
  sizeBytes: number;
}

const BUTTONS = ["cache-save", "cache-reset", "cache-clear-playlists", "cache-clear"];

function megabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
}

function render(view: CacheView): void {
  const grid = el("cache-kinds");
  grid.textContent = "";
  for (const { kind, label, days, defaultDays } of view.kinds) {
    const name = document.createElement("label");
    name.htmlFor = `cache-days-${kind}`;
    name.textContent = label;
    const input = document.createElement("input");
    input.id = `cache-days-${kind}`;
    input.type = "text";
    input.inputMode = "numeric";
    input.autocomplete = "off";
    input.value = String(days);
    input.dataset["kind"] = kind;
    const note = document.createElement("span");
    note.className = "hint";
    note.textContent = days === defaultDays ? `days` : `days (default ${defaultDays})`;
    grid.append(name, input, note);
  }
  el<HTMLInputElement>("cache-playlists").checked = view.playlists;
  el<HTMLInputElement>("cache-max").value = String(view.maxMegabytes);
  el("cache-size").textContent = `${megabytes(view.sizeBytes)} kept now, of ${view.maxMegabytes} MB; the least recently used goes first.`;
}

function run(work: () => Promise<void>): Promise<void> {
  return runSection("cache", BUTTONS, work);
}

async function refresh(): Promise<void> {
  try {
    render(await api<CacheView>("GET", "/api/cache", undefined, "all"));
  } catch (error) {
    showError(el("cache-error"), (error as Error).message);
  }
}

/** A field's whole number, or the text as typed (the server names what is wrong with it). */
function numberIn(text: string): number | string {
  return /^\s*\d+\s*$/.test(text) ? Number(text) : text;
}

function onSave(): Promise<void> {
  return run(async () => {
    const days: Record<string, number | string> = {};
    for (const input of el("cache-kinds").querySelectorAll<HTMLInputElement>("input[data-kind]")) {
      days[input.dataset["kind"]!] = numberIn(input.value);
    }
    const change = { days, playlists: el<HTMLInputElement>("cache-playlists").checked, maxMegabytes: numberIn(el<HTMLInputElement>("cache-max").value) };
    render(await api<CacheView>("PUT", "/api/cache", change, "all"));
    showError(el("cache-result"), "Saved.");
  });
}

function onReset(): Promise<void> {
  return run(async () => {
    render(await api<CacheView>("POST", "/api/cache/reset", undefined, "all"));
    showError(el("cache-result"), "Back to the defaults.");
  });
}

function onClear(kind?: "playlists"): Promise<void> {
  return run(async () => {
    render(await api<CacheView>("POST", "/api/cache/clear", kind === undefined ? {} : { kind }, "all"));
    showError(el("cache-result"), kind === undefined ? "The cache is cleared." : "Saved playlists are cleared.");
  });
}

/** Wire up the Cache area. Call once on load. */
export function initCacheSettings(): void {
  el("cache-save").addEventListener("click", () => void onSave());
  el("cache-reset").addEventListener("click", () => void onReset());
  el("cache-clear-playlists").addEventListener("click", () => void onClear("playlists"));
  el("cache-clear").addEventListener("click", () => void onClear());
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "accounts") {
      void refresh();
    }
  });
}
