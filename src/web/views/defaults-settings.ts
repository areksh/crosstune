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
import { fieldValues, fitOptions, forgetOnDefaultChange, KEEP_FIELDS, FIT_FIELDS, keepToSave } from "../../ui/defaults.js";
import { defaultsChange } from "../../ui/preferences-form.js";
import { SEED_CAPS } from "../../features/tool-limits.js";
import type { Defaults, Settings } from "../../settings/model.js";
import { RELEASE_TYPES, type ReleaseType } from "../../services/releases.js";
import { el, showError } from "../dom.js";
import { onSettingsLoaded, saveSettings, settings } from "../never.js";
import { isSuggestFrom, SUGGEST_SOURCES } from "../../settings/model.js";
import { SOURCE_LABELS } from "../../sources/names.js";
import { chosenSimilarFrom, fillSimilarFrom } from "./similar-from.js";
import { VIEW_SHOWN } from "../route-state.js";
import { connectedServices, forgetService, rememberedService } from "../service.js";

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
  const offered = [...select(FIT_FIELDS[0]!).options]
    // Not a length added to the tool for a saved default (src/web/defaults.ts): only the saved one is added here.
    .filter((option) => option.dataset["savedLength"] !== "1")
    .map((option) => [option.value, option.text] as const);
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
  const then = select("defaults-keep-then");
  then.disabled = select("defaults-keep").value === "";
  if (then.disabled) {
    // A tie-break with nothing to break: shown as not saved, as it will not be.
    then.value = "";
  }
}

function fillFrom(loaded: Settings): void {
  const defaults = loaded.defaults;
  buildOptions(defaults);
  // As the Deduplicator's own selects show the chain (a tie-break of first-added is no tie-break).
  const shown = fieldValues(defaults).values;
  select("defaults-keep").value = shown[KEEP_FIELDS.first] ?? "";
  select("defaults-keep-then").value = shown[KEEP_FIELDS.then] ?? "";
  syncThen();
  el<HTMLInputElement>("defaults-public").checked = defaults.publicPlaylists;
  select("defaults-fit").value = defaults.fitMinutes === null ? "" : String(defaults.fitMinutes);
  select("defaults-service").value = defaults.service ?? "";
  fillSimilarFrom(select("defaults-similar-from"), defaults.similarFrom);
  const suggest = select("defaults-suggest-from");
  suggest.replaceChildren(...SUGGEST_SOURCES.map((value) => new Option(SOURCE_LABELS[value], value)));
  suggest.value = defaults.suggestFrom;
  const seeds = select("defaults-suggest-seeds");
  seeds.replaceChildren(new Option(NOT_SAVED, ""), ...SEED_CAPS.map((cap) => new Option(cap === "all" ? "all songs" : `${cap} songs`, String(cap))));
  seeds.value = defaults.suggestSeeds === null ? "" : String(defaults.suggestSeeds);
  for (const [id, saved] of NUMBER_FIELDS) {
    el<HTMLInputElement>(id).value = defaults[saved] === null ? "" : String(defaults[saved]);
  }
  for (const box of includeBoxes()) {
    box.checked = defaults.newReleasesInclude?.includes(box.value as ReleaseType) ?? false;
  }
}

const NUMBER_FIELDS = [
  ["defaults-tracks-per-artist", "tracksPerArtist"],
  ["defaults-suggest-count", "suggestCount"],
  ["defaults-releases-days", "newReleasesDays"],
  ["defaults-discovery-artists", "discoveryArtists"],
  ["defaults-discovery-tracks", "discoveryTracksPerArtist"],
] as const;

function includeBoxes(): HTMLInputElement[] {
  return RELEASE_TYPES.map((kind) => el<HTMLInputElement>(`defaults-include-${kind}`));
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
  const similar = chosenSimilarFrom(select("defaults-similar-from"));
  const suggest = isSuggestFrom(select("defaults-suggest-from").value) ? select("defaults-suggest-from").value : undefined;
  const serviceBefore = settings()?.defaults.service ?? null;
  try {
    const saved = await saveSettings({
      defaults: {
        keep: keepToSave(first, then) as KeepStrategy[],
        publicPlaylists: el<HTMLInputElement>("defaults-public").checked,
        fitMinutes: fit === "" ? null : Number(fit),
        service: service === "" ? null : service,
        // Left out when the select holds none: a save never overwrites the saved source with a made-up one.
        ...(similar !== undefined && { similarFrom: similar }),
        ...(suggest !== undefined && { suggestFrom: suggest }),
        ...defaultsChange({
          tracksPerArtist: el<HTMLInputElement>("defaults-tracks-per-artist").value,
          suggestCount: el<HTMLInputElement>("defaults-suggest-count").value,
          suggestSeeds: select("defaults-suggest-seeds").value,
          newReleasesDays: el<HTMLInputElement>("defaults-releases-days").value,
          discoveryArtists: el<HTMLInputElement>("defaults-discovery-artists").value,
          discoveryTracksPerArtist: el<HTMLInputElement>("defaults-discovery-tracks").value,
          include: includeBoxes().filter((box) => box.checked).map((box) => box.value),
        }),
      },
    });
    // A new default service opens the next load there, not on the service this browser remembers.
    if (forgetOnDefaultChange(rememberedService(), serviceBefore, saved.settings.defaults.service)) {
      forgetService();
    }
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
