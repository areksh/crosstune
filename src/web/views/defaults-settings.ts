/**
 * Settings' Defaults: the answers crosstune fills in when you give none (the
 * Deduplicator's keep chain, public playlists, a length to fit to, the service
 * tools open on). The controls are filled when the section is shown and after
 * a save, not on each re-read of the settings, so what is being edited is
 * kept. A save sends only `defaults`; the tools' own fields follow it
 * (src/web/defaults.ts).
 */

import type { KeepStrategy } from "../../features/deduplicate.js";
import { SERVICE_LABELS, type ServiceName } from "../../services/names.js";
import { fitOptions, KEEP_FIELDS, FIT_FIELDS } from "../../ui/defaults.js";
import type { Defaults, Settings } from "../../settings/model.js";
import { el, showError } from "../dom.js";
import { onSettingsLoaded, saveSettings, settings } from "../never.js";
import { VIEW_SHOWN } from "../route-state.js";
import { connectedServices } from "../service.js";

/** Whether the controls are due a fill: on showing the view. */
let fill = true;

const NOT_SAVED = "(not saved)";

function select(id: string): HTMLSelectElement {
  return el<HTMLSelectElement>(id);
}

/** Options copied from a tool's own select, so the two never disagree about what is offered. */
function copyOptions(into: HTMLSelectElement, from: string, first: [string, string]): void {
  const options = [...select(from).options].filter((option) => option.value !== "");
  into.replaceChildren(new Option(first[1], first[0]), ...options.map((option) => new Option(option.text, option.value)));
}

function buildOptions(defaults: Defaults): void {
  copyOptions(select("defaults-keep"), KEEP_FIELDS.first, ["", NOT_SAVED]);
  copyOptions(select("defaults-keep-then"), KEEP_FIELDS.then, ["", NOT_SAVED]);
  // The lengths the tools offer, plus the saved one when it is none of them (set on the command line).
  const fit = select("defaults-fit");
  const offered = [...select(FIT_FIELDS[0]!).options].map((option) => [option.value, option.text] as const);
  const extra = fitOptions(offered.map(([value]) => value), defaults.fitMinutes);
  fit.replaceChildren(
    ...offered.map(([value, text]) => new Option(text, value)),
    ...(extra === undefined ? [] : [new Option(extra.label, extra.value)]),
  );
  // The connected services; a saved one that is not connected stays, marked, so saving does not clear it.
  const connected: readonly ServiceName[] = connectedServices();
  const saved = defaults.service;
  const listed: ServiceName[] = saved !== null && !connected.includes(saved) ? [...connected, saved] : [...connected];
  select("defaults-service").replaceChildren(
    new Option("The first connected", ""),
    ...listed.map((service) => new Option(connected.includes(service) ? SERVICE_LABELS[service] : `${SERVICE_LABELS[service]} (not connected)`, service)),
  );
}

function syncThen(): void {
  select("defaults-keep-then").disabled = select("defaults-keep").value === "";
}

function fillFrom(loaded: Settings): void {
  const defaults = loaded.defaults;
  buildOptions(defaults);
  select("defaults-keep").value = defaults.keep[0] ?? "";
  select("defaults-keep-then").value = defaults.keep[1] ?? "";
  syncThen();
  el<HTMLInputElement>("defaults-public").checked = defaults.publicPlaylists;
  select("defaults-fit").value = defaults.fitMinutes === null ? "" : String(defaults.fitMinutes);
  select("defaults-service").value = defaults.service ?? "";
}

function show(): void {
  const loaded = settings();
  el<HTMLButtonElement>("defaults-save").disabled = loaded === undefined;
  if (loaded === undefined || !fill) {
    return;
  }
  fill = false;
  fillFrom(loaded);
}

async function onSave(): Promise<void> {
  const save = el<HTMLButtonElement>("defaults-save");
  const first = select("defaults-keep").value;
  const then = select("defaults-keep-then").value;
  const fit = select("defaults-fit").value;
  const service = select("defaults-service").value;
  save.disabled = true;
  showError(el("defaults-error"), undefined);
  showError(el("defaults-result"), undefined);
  try {
    const saved = await saveSettings({
      defaults: {
        keep: [first, then].filter((value) => value !== "") as KeepStrategy[],
        publicPlaylists: el<HTMLInputElement>("defaults-public").checked,
        fitMinutes: fit === "" ? null : Number(fit),
        service: service === "" ? null : service,
      },
    });
    fill = false;
    fillFrom(saved.settings);
    showError(el("defaults-result"), "Saved.");
  } catch (error) {
    showError(el("defaults-error"), (error as Error).message);
  } finally {
    save.disabled = settings() === undefined;
  }
}

/** Wire up the Defaults section. Call once on load. */
export function initDefaultsSettings(): void {
  el("defaults-save").addEventListener("click", () => void onSave());
  select("defaults-keep").addEventListener("change", syncThen);
  onSettingsLoaded(show);
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "accounts") {
      // The Never-list's read on showing the view reaches show(), which refills.
      fill = true;
    }
  });
}
