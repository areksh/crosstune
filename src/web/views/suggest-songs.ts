/**
 * Suggest songs view: songs like the ones in a playlist, from Last.fm or ListenBrainz.
 *
 * The page drives a run in batches so it can show progress and be stopped:
 * `seeds` chooses the songs to ask about, `ask` warms the source's answers 25 at
 * a time, `find` ranks them and looks for the next few on the service. Only
 * the seeds whose ask batch succeeded are passed to find, so a run cut short
 * (Stop, or a failed batch) ranks from what has come back. The list is
 * ticked and added with the ordinary commit. The source is the route's (the
 * tool is hosted) and every request goes to the playlist's own service. The
 * source chosen when a run starts is sent on every call of it. DOM
 * glue; what a run sends next and how it is worded is in src/ui/suggest-songs.ts.
 */

import type { SeedSong, SongSuggestion } from "../../features/suggest-songs.js";
import { serviceOf, type PlaylistId, type TrackId } from "../../services/ids.js";
import { SERVICE_LABELS } from "../../services/names.js";
import { parseRoute } from "../../ui/routes.js";
import { songLine } from "../../ui/song-line.js";
import {
  afterAdd,
  afterFind,
  ASK_BATCH,
  batches,
  canGoOn,
  countsLine,
  firstRunEstimate,
  initialTicks,
  isSourceOff,
  joinErrors,
  nextFind,
  nextPhase,
  pressStop,
  progressLine,
  startControl,
  startFind,
  type Control,
  type FindState,
} from "../../ui/suggest-songs.js";
import { api } from "../api.js";
import { songButtons } from "../player/buttons.js";
import { coverSlot } from "../artwork.js";
import { el, showError } from "../dom.js";
import { VIEW_SHOWN } from "../route-state.js";
import { choiceList } from "../song-choice.js";
import { isSuggestFrom, type SuggestFrom } from "../../settings/model.js";
import { SOURCE_LABELS } from "../../sources/names.js";
import { onSettingsLoaded, settings } from "../never.js";
import { chosenSuggestFrom, fillSuggestFrom } from "./suggest-from.js";
import { SOURCES_CHANGED, sourceOn } from "./source-settings.js";

interface Row {
  suggestion: SongSuggestion;
  item: HTMLLIElement;
  tick: HTMLInputElement;
  /** A song picked among the options; null: left out; undefined: the first. */
  chosen: TrackId | null | undefined;
}

interface Found {
  suggestions: SongSuggestion[];
  missing: number;
  next: number | null;
  candidates: number;
}

/** The playlist the list on show was made for. */
let listed: PlaylistId | undefined;
/** Changes whenever a run starts or the page is reset: an older run's answers are dropped. */
let run = 0;
let busy = false;
/** Where the run is; Stop ends the phase it is pressed in. */
let control: Control = startControl("done");
/** The last find ended in an error or a Stop. */
let interrupted = false;
let sourceOff = false;
/** The source the run on show was started with; every call of it names this one, whatever the select says since. */
let runFrom: SuggestFrom = "lastfm";
let rows: Row[] = [];
/** The seeds whose ask batch succeeded: the only ones find is given. */
let answered: SeedSong[] = [];
let finding: FindState = startFind(0);
let asked = 0;
let known = 0;
let adding = false;

/** The playlist the route names, with its service; undefined off a Suggest songs route. */
function chosen(): { playlistId: PlaylistId; service: ReturnType<typeof serviceOf> } | undefined {
  const route = parseRoute(location.hash);
  return route.kind === "playlist" && route.tool === "suggest-songs"
    ? { playlistId: route.id, service: serviceOf(route.id) }
    : undefined;
}

/** Wire up the Suggest songs view. Call once on load. */
export function initSuggestSongsView(): void {
  el("suggest-run").addEventListener("click", () => void onRun());
  el("suggest-stop").addEventListener("click", () => {
    control = pressStop(control);
    el<HTMLButtonElement>("suggest-stop").disabled = true;
  });
  el("suggest-go-on").addEventListener("click", () => void onGoOn());
  el("suggest-add").addEventListener("click", () => void onAdd());
  const from = el<HTMLSelectElement>("suggest-from");
  fillSuggestFrom(from, "lastfm");
  from.addEventListener("change", () => {
    from.dataset["touched"] = "1";
    void showOffState();
  });
  // The saved default fills it until the person chooses another.
  onSettingsLoaded(() => {
    const saved = settings()?.defaults.suggestFrom;
    if (saved !== undefined && from.dataset["touched"] !== "1") {
      fillSuggestFrom(from, saved);
      void showOffState();
    }
  });
  window.addEventListener(SOURCES_CHANGED, () => void showOffState());
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "suggest-songs") {
      void onShown();
    }
  });
}

async function onShown(): Promise<void> {
  const where = chosen();
  if (where !== undefined && where.playlistId !== listed) {
    reset();
    listed = where.playlistId;
  }
  await showOffState();
}

/** The source the select shows (the saved default until chosen); Last.fm before the settings are read. */
function selected(): SuggestFrom {
  return chosenSuggestFrom(el<HTMLSelectElement>("suggest-from")) ?? "lastfm";
}

/** Show the form when the chosen source is on, else the hint naming it. A run keeps its own source while it is on show. */
async function showOffState(): Promise<void> {
  const from = selected();
  const on = await sourceOn(from);
  if (from !== selected()) return;
  el("suggest-off-name").textContent = SOURCE_LABELS[from];
  el("suggest-off").hidden = on;
  el("suggest-form").hidden = !on;
}

/** Forget the list and cancel a run in flight. */
function reset(): void {
  run += 1;
  busy = false;
  control = startControl("done");
  interrupted = false;
  sourceOff = false;
  rows = [];
  answered = [];
  finding = startFind(0);
  asked = 0;
  known = 0;
  el("suggest-list").textContent = "";
  el("suggest-review").hidden = true;
  for (const id of ["suggest-estimate", "suggest-error", "suggest-add-error", "suggest-add-result"]) {
    showError(el(id), undefined);
  }
  setRunning(false);
}

function setRunning(running: boolean): void {
  busy = running;
  el<HTMLButtonElement>("suggest-run").disabled = running;
  // The select cannot disagree with the source the run on show was started with.
  el<HTMLSelectElement>("suggest-from").disabled = running;
  el<HTMLButtonElement>("suggest-run").textContent = running ? "Working..." : "Suggest";
  const stop = el<HTMLButtonElement>("suggest-stop");
  stop.hidden = !running;
  stop.disabled = false;
  el("suggest-progress-box").hidden = !running;
  updateGoOn();
}

/** Go on is offered only when another find can return something. */
function updateGoOn(): void {
  el<HTMLButtonElement>("suggest-go-on").hidden =
    busy || !canGoOn({ answered: answered.length, known, find: finding, interrupted, sourceOff: sourceOff });
}

/** The run moves to its next phase; the Stop button works again in it. */
function advance(): void {
  control = nextPhase(control, known);
  el<HTMLButtonElement>("suggest-stop").disabled = false;
}

/** Show an error from a batch, keeping an earlier one; the source found off swaps the page to its hint. */
function fail(error: unknown): void {
  const node = el("suggest-error");
  const message = (error as Error).message;
  showError(node, joinErrors(node.hidden ? undefined : node.textContent ?? undefined, message));
  if (isSourceOff(error)) {
    sourceOff = true;
    el("suggest-off-name").textContent = SOURCE_LABELS[runFrom];
    el("suggest-off").hidden = false;
    el("suggest-form").hidden = true;
  }
}

function progress(phase: "ask" | "find", done: number, total: number, service: string): void {
  const source = SOURCE_LABELS[runFrom];
  const bar = el<HTMLProgressElement>("suggest-progress");
  bar.max = Math.max(total, 1);
  bar.value = done;
  el("suggest-progress-line").textContent = progressLine(phase, done, total, service, source);
}

function readCount(): number | undefined {
  const value = Number(el<HTMLInputElement>("suggest-count").value);
  return Number.isInteger(value) && value >= 1 && value <= 100 ? value : undefined;
}

async function onRun(): Promise<void> {
  const where = chosen();
  if (where === undefined || busy) {
    return;
  }
  const errorNode = el("suggest-error");
  const count = readCount();
  if (count === undefined) {
    showError(errorNode, "How many must be a whole number from 1 to 100.");
    return;
  }
  reset();
  listed = where.playlistId;
  const from = chosenSuggestFrom(el<HTMLSelectElement>("suggest-from"));
  if (from === undefined) {
    showError(errorNode, "Choose where similar songs come from.");
    return;
  }
  runFrom = from;
  const mine = run;
  const service = SERVICE_LABELS[where.service];
  const capValue = el<HTMLSelectElement>("suggest-cap").value;
  const cap = capValue === "all" ? "all" : Number(capValue);
  finding = startFind(count);
  control = startControl();
  setRunning(true);
  try {
    progress("ask", 0, 1, service);
    const chosenSeeds = await api<{ seeds: SeedSong[]; uncached: number; perSecond: number }>(
      "POST",
      "/api/suggest-songs/seeds",
      { playlistId: where.playlistId, cap, from: runFrom },
      where.service,
    );
    if (mine !== run) return;
    const estimate = el("suggest-estimate");
    showError(
      estimate,
      chosenSeeds.uncached > 0
        ? `${SOURCE_LABELS[runFrom]} has not been asked about ${chosenSeeds.uncached} of these songs yet. The first run takes ${firstRunEstimate(chosenSeeds.uncached, count, chosenSeeds.perSecond)}; later runs are quicker.`
        : undefined,
    );
    if (chosenSeeds.seeds.length === 0) {
      showError(errorNode, "There are no songs in this playlist to ask about.");
      return;
    }
    await askAll(chosenSeeds.seeds, where.service, service, mine);
    if (mine !== run) return;
    advance();
    await findMore(where, service, mine);
  } catch (error) {
    if (mine === run) fail(error);
  } finally {
    if (mine === run) {
      control = startControl("done");
      finish(service);
    }
  }
}

/** Ask the source batch by batch; a stop or a failed batch ends asking and keeps the seeds answered so far. */
async function askAll(
  seeds: readonly SeedSong[],
  on: ReturnType<typeof serviceOf>,
  service: string,
  mine: number,
): Promise<void> {
  let done = 0;
  progress("ask", 0, seeds.length, service);
  for (const batch of batches(seeds, ASK_BATCH)) {
    if (control.stopped) return;
    try {
      const result = await api<{ answered: number; unknown: number }>("POST", "/api/suggest-songs/ask", { seeds: batch, from: runFrom }, on);
      if (mine !== run) return;
      answered.push(...batch);
      asked += batch.length;
      known += result.answered;
    } catch (error) {
      if (mine === run) fail(error);
      return;
    }
    done += batch.length;
    progress("ask", done, seeds.length, service);
  }
}

/** Find from the answered seeds until enough, the ranking is used up, a stop or an error. */
async function findMore(where: NonNullable<ReturnType<typeof chosen>>, service: string, mine: number): Promise<void> {
  if (control.phase !== "finding") return;
  interrupted = false;
  progress("find", finding.found, finding.want, service);
  for (let request = nextFind(finding); request !== undefined; request = nextFind(finding)) {
    if (control.stopped) {
      interrupted = true;
      return;
    }
    let answer: Found;
    try {
      answer = await api<Found>(
        "POST",
        "/api/suggest-songs/find",
        { playlistId: where.playlistId, seeds: answered, from: runFrom, ...request },
        where.service,
      );
    } catch (error) {
      interrupted = true;
      if (mine === run) fail(error);
      return;
    }
    if (mine !== run) return;
    finding = afterFind(finding, answer);
    append(answer.suggestions);
    progress("find", Math.min(finding.found, finding.want), finding.want, service);
  }
}

async function onGoOn(): Promise<void> {
  const where = chosen();
  if (where === undefined || busy || answered.length === 0) {
    return;
  }
  const mine = run;
  const service = SERVICE_LABELS[where.service];
  showError(el("suggest-error"), undefined);
  control = startControl("finding");
  setRunning(true);
  try {
    await findMore(where, service, mine);
  } finally {
    if (mine === run) {
      control = startControl("done");
      finish(service);
    }
  }
}

/** The run ended, however: show the counts and what may be done next. */
function finish(service: string): void {
  setRunning(false);
  el("suggest-review").hidden = false;
  el("suggest-counts").textContent = countsLine(asked, known, finding.missing, service, SOURCE_LABELS[runFrom]);
  updateAdd();
}

function append(suggestions: readonly SongSuggestion[]): void {
  const ticks = initialTicks(suggestions);
  const list = el("suggest-list");
  suggestions.forEach((suggestion, index) => {
    const tick = document.createElement("input");
    tick.type = "checkbox";
    tick.checked = ticks[index] ?? false;
    tick.setAttribute("aria-label", `Add ${songLine(suggestion.track)}`);
    const text = document.createElement("div");
    const song = document.createElement("span");
    song.className = "suggest-song";
    song.textContent = songLine(suggestion.track);
    const because = document.createElement("span");
    because.className = "hint suggest-because";
    because.textContent = `Because of: ${suggestion.candidate.because
      .slice(0, 3)
      .map((seed) => songLine({ title: seed.title, artist: seed.artist }))
      .join(", ")}`;
    text.append(song, because);
    const buttons = songButtons(suggestion.track, () => suggestions.map((s) => s.track));
    if (buttons !== undefined) text.appendChild(buttons);
    const item = document.createElement("li");
    item.className = "suggest-row";
    item.append(tick, coverSlot(suggestion.track.image, suggestion.track.title), text);
    const row: Row = { suggestion, item, tick, chosen: undefined };
    if (suggestion.grade === "likely") {
      const choices = choiceList(
        [
          {
            song: "Which song?",
            why: "A close match, not certainly the same song.",
            options: suggestion.options,
            onChange: (choice) => {
              row.chosen = choice;
              if (choice !== undefined) {
                tick.checked = choice !== null;
              }
              updateAdd();
            },
          },
        ],
        { heading: "", hint: "", leaveOut: "Leave it out" },
      );
      choices.querySelectorAll("h3, p").forEach((node) => ((node as HTMLElement).hidden = true));
      text.appendChild(choices);
    }
    tick.addEventListener("change", updateAdd);
    list.appendChild(item);
    rows.push(row);
  });
}

/** The songs Add would send, as the user has chosen them. */
function ticked(): { row: Row; id: TrackId }[] {
  return rows.flatMap((row) =>
    row.tick.checked && row.chosen !== null ? [{ row, id: row.chosen ?? row.suggestion.track.id }] : [],
  );
}

function updateAdd(): void {
  const n = ticked().length;
  el("suggest-count-line").textContent = `${n} of ${rows.length} ticked`;
  el<HTMLButtonElement>("suggest-add").disabled = n === 0 || adding;
}

async function onAdd(): Promise<void> {
  const where = chosen();
  const picked = ticked();
  if (where === undefined || adding || picked.length === 0) {
    return;
  }
  const errorNode = el("suggest-add-error");
  const resultNode = el("suggest-add-result");
  showError(errorNode, undefined);
  showError(resultNode, undefined);
  const mine = run;
  const trackIds = picked.map((song) => song.id);
  adding = true;
  const button = el<HTMLButtonElement>("suggest-add");
  button.disabled = true;
  button.textContent = "Adding...";
  try {
    const result = await api<{ added: TrackId[]; skipped: TrackId[] }>(
      "POST",
      "/api/commit",
      { trackIds, target: { type: "existing", playlistId: where.playlistId }, tool: "suggest-songs" },
      where.service,
    );
    if (mine !== run) return;
    // Added, or already there: either way the song leaves the list and stays out of a further find
    // (the playlist holds it). Only the added ones join `exclude`: a later find ranks without them,
    // as the run's first find did, and one already there before the run must stay held.
    const sent = new Set(picked.map((song) => song.row));
    rows = rows.filter((row) => !sent.has(row));
    sent.forEach((row) => row.item.remove());
    finding = afterAdd(finding, result.added, sent.size);
    const n = result.added.length;
    showError(
      resultNode,
      `Added ${n} song${n === 1 ? "" : "s"}.${result.skipped.length > 0 ? ` ${result.skipped.length} already there, skipped.` : ""}`,
    );
  } catch (error) {
    if (mine === run) showError(errorNode, (error as Error).message);
  } finally {
    adding = false;
    button.textContent = "Add ticked songs";
    if (mine === run) {
      updateGoOn();
      updateAdd();
    }
  }
}
