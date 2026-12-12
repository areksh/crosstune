/**
 * Compare-playlists view.
 *
 * Flow: choose two playlists (or one and the favourites), compare; the summary
 * and overlap stay on top, the Artists, Songs and Versions tabs list what
 * differs, each list with tick boxes and the actions its side allows (only a
 * playlist of your own is written to). Each action is confirmed, saved, and
 * the two are compared again: a plan's entry ids are never used twice. DOM
 * glue; the comparing is src/features/compare.ts, the page logic
 * src/ui/compare-view.ts.
 */

import {
  copiesFor,
  makeLike,
  removalOf,
  songsOfArtists,
  type ArtistRow,
  type ComparePlan,
  type CompareSide,
  type Which,
} from "../../features/compare.js";
import type { ManagerPlaylist, RemovalReport } from "../../features/playlist-manager.js";
import { labelOf } from "../../services/errors.js";
import { serviceOf, type PlaylistId, type TrackId } from "../../services/ids.js";
import type { Track } from "../../services/model.js";
import type { ServiceName } from "../../services/names.js";
import { neverOffer } from "../../ui/never-offer.js";
import { artistGroups, reviewLines, songGroups, summaryLine, swapped, TickMemory, writable, type SideFacts } from "../../ui/compare-view.js";
import { parseRoute } from "../../ui/routes.js";
import { api } from "../api.js";
import { openDialog } from "../dialog.js";
import { songButtons } from "../player/buttons.js";
import { el, showError } from "../dom.js";
import { refreshLibrary } from "../library.js";
import { settings } from "../never.js";
import { VIEW_SHOWN } from "../route-state.js";
import { describeTransfer, reviewTransfer, sendPicks } from "../transfer.js";
import { offerNeverList } from "./playlists.js";

const FAVOURITES = "favourites:";
const SIDES_KEY = "crosstune:compare-sides";

let playlists: ManagerPlaylist[] | undefined;
let plan: ComparePlan | undefined;
/** The choice the plan on show was made from, as select values: A, B. */
let shownFrom: [string, string] | undefined;
let requestId = 0;
/** What was unticked in the lists, kept across redraws of one plan. */
const ticks = new TickMemory();
let tab: "artists" | "songs" | "versions" = "artists";
/** Ids handed over (the sidebar's two ticked, or the route's playlist), applied once the lists are in. */
let handed: string[] | undefined;
let wantHanded = false;

/** Wire up the compare view. Call once on load. */
export function initCompareView(): void {
  el("compare-resolve").addEventListener("click", () => void onResolve());
  el("compare-swap").addEventListener("click", onSwap);
  el("compare-credits").addEventListener("change", () => {
    if (plan !== undefined) {
      void onResolve();
    }
  });
  el("compare-out-of-step").addEventListener("change", render);
  el("compare-like-a").addEventListener("click", () => void onMakeLike("a"));
  el("compare-like-b").addEventListener("click", () => void onMakeLike("b"));
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-compare-tab]")) {
    button.addEventListener("click", () => {
      tab = button.dataset["compareTab"] as typeof tab;
      render();
    });
  }
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail !== "compare") {
      return;
    }
    const route = parseRoute(location.hash);
    if (route.kind === "playlist") {
      handed = [String(route.id)];
    }
    wantHanded = true;
    if (playlists === undefined) {
      void loadPlaylists();
    } else {
      applyHanded();
    }
  });
}

/**
 * Start Compare on these two playlists (ticked in the library), on the next
 * page: kept in sessionStorage and applied once Compare is shown on a page
 * that stays, as Combine's hand-over is.
 */
export function useCompareSides(ids: readonly PlaylistId[]): void {
  try {
    sessionStorage.setItem(SIDES_KEY, JSON.stringify(ids));
  } catch {
    handed = ids.map(String);
  }
}

async function loadPlaylists(): Promise<void> {
  try {
    ({ playlists } = await api<{ playlists: ManagerPlaylist[] }>("GET", "/api/manager/playlists", undefined, "all"));
  } catch (error) {
    showError(el("compare-resolve-error"), (error as Error).message);
    playlists = [];
  }
  fillSelect(el<HTMLSelectElement>("compare-a"), 0);
  fillSelect(el<HTMLSelectElement>("compare-b"), 1);
  if (wantHanded) {
    applyHanded();
  }
}

function services(): ServiceName[] {
  return [...new Set((playlists ?? []).map((p) => serviceOf(p.id)))];
}

function fillSelect(select: HTMLSelectElement, index: number): void {
  const previous = select.value;
  select.textContent = "";
  select.appendChild(new Option("Choose...", ""));
  const several = services().length > 1;
  for (const service of services()) {
    select.appendChild(new Option(several ? `Your favourite tracks (${labelOf(service)})` : "Your favourite tracks", `${FAVOURITES}${service}`));
  }
  for (const playlist of playlists ?? []) {
    const where = several ? ` · ${labelOf(serviceOf(playlist.id))}` : "";
    const count = playlist.trackCount === undefined ? "" : ` (${playlist.trackCount})`;
    select.appendChild(new Option(`${playlist.name}${count}${where}`, String(playlist.id)));
  }
  const has = (value: string): boolean => [...select.options].some((o) => o.value === value);
  select.value = has(previous) ? previous : String(playlists?.[index]?.id ?? "");
}

function applyHanded(): void {
  wantHanded = false;
  let ids = handed;
  handed = undefined;
  try {
    const stored = sessionStorage.getItem(SIDES_KEY);
    sessionStorage.removeItem(SIDES_KEY);
    const parsed: unknown = stored === null ? undefined : JSON.parse(stored);
    if (Array.isArray(parsed) && parsed.every((id) => typeof id === "string")) {
      ids = parsed as string[];
    }
  } catch {
    // Nothing stored.
  }
  if (ids === undefined) {
    return;
  }
  const selects = [el<HTMLSelectElement>("compare-a"), el<HTMLSelectElement>("compare-b")];
  ids.slice(0, 2).forEach((id, i) => {
    const select = selects[i]!;
    if ([...select.options].some((o) => o.value === id)) {
      select.value = id;
    }
  });
  if (ids.length === 2) {
    void onResolve();
  }
}

/** A select's value as a side, and the service it is on (the favourites': theirs). */
function sideOf(value: string): { side: CompareSide; service: ServiceName } | undefined {
  if (value === "") {
    return undefined;
  }
  if (value.startsWith(FAVOURITES)) {
    return { side: { type: "favourites" }, service: value.slice(FAVOURITES.length) as ServiceName };
  }
  const id = value as PlaylistId;
  return { side: { type: "playlist", playlistId: id }, service: serviceOf(id) };
}

/** Where a comparison of these two is asked: their one service, or all of them. */
function serviceFor(a: { service: ServiceName }, b: { service: ServiceName }): ServiceName | "all" {
  return a.service === b.service ? a.service : "all";
}

function onSwap(): void {
  const a = el<HTMLSelectElement>("compare-a");
  const b = el<HTMLSelectElement>("compare-b");
  [a.value, b.value] = [b.value, a.value];
  if (plan !== undefined && shownFrom !== undefined && a.value === shownFrom[1] && b.value === shownFrom[0]) {
    plan = swapped(plan);
    shownFrom = [a.value, b.value];
    render();
  }
}

async function onResolve(): Promise<void> {
  const errorNode = el("compare-resolve-error");
  showError(errorNode, undefined);
  const values: [string, string] = [el<HTMLSelectElement>("compare-a").value, el<HTMLSelectElement>("compare-b").value];
  const a = sideOf(values[0]);
  const b = sideOf(values[1]);
  if (a === undefined || b === undefined) {
    showError(errorNode, "Choose two playlists.");
    return;
  }
  if (values[0] === values[1]) {
    showError(errorNode, "Choose two different playlists.");
    return;
  }
  const on = serviceFor(a, b);
  if (on === "all" && (a.side.type === "favourites" || b.side.type === "favourites")) {
    showError(errorNode, "Your favourites can be compared only with a playlist on the same service.");
    return;
  }
  const mine = ++requestId;
  const button = el<HTMLButtonElement>("compare-resolve");
  button.disabled = true;
  button.textContent = "Comparing...";
  try {
    const result = await api<ComparePlan>(
      "POST",
      "/api/compare/resolve",
      { a: a.side, b: b.side, includeCredits: el<HTMLInputElement>("compare-credits").checked },
      on,
    );
    if (mine === requestId) {
      plan = result;
      shownFrom = values;
      render();
    }
  } catch (error) {
    if (mine === requestId) {
      showError(errorNode, (error as Error).message);
    }
  } finally {
    if (mine === requestId) {
      button.disabled = false;
      button.textContent = "Compare";
    }
  }
}

function facts(which: Which): SideFacts {
  const side = plan?.sides[which === "a" ? 0 : 1];
  if (side === undefined || side.type === "favourites") {
    return { owned: false, favourites: true };
  }
  return { owned: playlists?.find((p) => p.id === side.playlistId)?.owned ?? false, favourites: false };
}

function labelOfSide(which: Which): string {
  return plan?.labels[which === "a" ? 0 : 1] ?? which.toUpperCase();
}

// ---- Drawing -----------------------------------------------------------------

function render(): void {
  const review = el("compare-review");
  if (plan === undefined) {
    review.hidden = true;
    return;
  }
  review.hidden = false;
  ticks.forPlan(plan);
  const [a, b] = plan.labels;
  const { summary } = plan;
  el("compare-summary").textContent = `${summary.both} in both (${Math.round(summary.overlap * 100)}%)`;
  el("compare-facts").textContent =
    `${summaryLine(plan)}. ` +
    `Artists: ${summary.artistsA} in A, ${summary.artistsB} in B, ${summary.artistsBoth} in both. ` +
    `Albums: ${summary.albumsA} in A, ${summary.albumsB} in B, ${summary.albumsBoth} in both.`;
  renderBar(plan);
  for (const which of ["a", "b"] as const) {
    const button = el<HTMLButtonElement>(`compare-like-${which}`);
    const other = which === "a" ? b : a;
    button.hidden = !writable(facts(which)) || summary.onlyA + summary.onlyB === 0;
    button.textContent = `Make ${labelOfSide(which)} like ${other}...`;
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-compare-tab]")) {
    button.setAttribute("aria-pressed", String(button.dataset["compareTab"] === tab));
  }
  for (const name of ["artists", "songs", "versions"] as const) {
    el(`compare-tab-${name}`).hidden = name !== tab;
  }
  renderArtists(plan);
  renderSongs(plan);
  renderVersions(plan);
}

function renderBar(shown: ComparePlan): void {
  const [a, b] = shown.labels;
  const segments = [
    { key: "first", count: shown.summary.onlyA, label: `Only in ${a}` },
    { key: "shared", count: shown.summary.both, label: "In both" },
    { key: "others", count: shown.summary.onlyB, label: `Only in ${b}` },
  ];
  const bar = el("compare-overlap-bar");
  bar.textContent = "";
  bar.setAttribute("aria-label", segments.map((s) => `${s.label}: ${s.count}`).join(", "));
  const legend = el("compare-overlap-legend");
  legend.textContent = "";
  for (const segment of segments) {
    if (segment.count > 0) {
      const part = document.createElement("span");
      part.className = `overlap-${segment.key}`;
      part.style.flexGrow = String(segment.count);
      bar.appendChild(part);
    }
    const item = document.createElement("span");
    item.className = "legend-item";
    const swatch = document.createElement("span");
    swatch.className = `swatch overlap-${segment.key}`;
    swatch.setAttribute("aria-hidden", "true");
    item.append(swatch, `${segment.label}: ${segment.count}`);
    legend.appendChild(item);
  }
}

interface Column {
  /** Names the list for the tick memory. */
  key: string;
  /** Whether a row starts ticked. */
  ticked: boolean;
  title: string;
  rows: Array<{ value: string; text: string; count: string; flag?: string; track?: Track }>;
  actions: Array<{ text: string; act: (ticked: string[]) => void }>;
}

function column(spec: Column): HTMLElement {
  const col = document.createElement("section");
  col.className = "compare-col";
  const head = document.createElement("h3");
  head.textContent = `${spec.title} (${spec.rows.length})`;
  col.appendChild(head);
  if (spec.rows.length === 0) {
    const none = document.createElement("p");
    none.className = "hint";
    none.textContent = "None.";
    col.appendChild(none);
    return col;
  }
  const tickable = spec.actions.length > 0;
  const list = document.createElement("ul");
  const columnTracks = (): Track[] => spec.rows.flatMap((r) => (r.track === undefined ? [] : [r.track]));
  for (const row of spec.rows) {
    const item = document.createElement("li");
    const label = document.createElement("label");
    if (tickable) {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = ticks.ticked(spec.key, row.value, spec.ticked);
      box.value = row.value;
      box.addEventListener("change", () => ticks.set(spec.key, row.value, box.checked));
      label.appendChild(box);
    }
    const name = document.createElement("span");
    name.textContent = row.text;
    label.appendChild(name);
    if (row.flag !== undefined) {
      const flag = document.createElement("span");
      flag.className = "flag";
      flag.textContent = row.flag;
      label.appendChild(flag);
    }
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = row.count;
    label.appendChild(count);
    item.appendChild(label);
    if (row.track !== undefined) {
      const buttons = songButtons(row.track, columnTracks);
      if (buttons !== undefined) item.appendChild(buttons);
    }
    list.appendChild(item);
  }
  col.appendChild(list);
  if (tickable) {
    const actions = document.createElement("div");
    actions.className = "actions";
    for (const action of spec.actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary small";
      button.textContent = action.text;
      button.addEventListener("click", () => {
        const ticked = [...list.querySelectorAll<HTMLInputElement>("input:checked")].map((box) => box.value);
        if (ticked.length === 0) {
          showError(el("compare-error"), "Tick at least one.");
          return;
        }
        action.act(ticked);
      });
      actions.appendChild(button);
    }
    col.appendChild(actions);
  }
  return col;
}

/** The actions for a list of what only `has` has: remove it there, or add it to the other side. */
function differenceActions(has: Which, kind: "artists" | "songs"): Column["actions"] {
  const other: Which = has === "a" ? "b" : "a";
  const actions: Column["actions"] = [];
  const songsOf = (ticked: string[]): number[] =>
    kind === "artists" ? songsOfArtists(plan!, has, ticked) : ticked.map(Number);
  if (writable(facts(has))) {
    actions.push({
      text: `Remove from ${labelOfSide(has)}`,
      act: (ticked) => void onRemove(has, songsOf(ticked), kind === "artists" ? artistNames(ticked) : []),
    });
  }
  if (writable(facts(other))) {
    actions.push({
      text: `Add to ${labelOfSide(other)}`,
      act: (ticked) => void onAdd(other, copiesFor(plan!, other, songsOf(ticked))),
    });
  }
  return actions;
}

function artistNames(keys: readonly string[]): string[] {
  return (plan?.artists ?? []).filter((row) => keys.includes(row.key)).map((row) => row.name);
}

function songCount(n: number): string {
  return `${n} song${n === 1 ? "" : "s"}`;
}

function renderArtists(shown: ComparePlan): void {
  const [a, b] = shown.labels;
  const groups = artistGroups(shown, el<HTMLInputElement>("compare-out-of-step").checked);
  const rowOf = (row: ArtistRow, count: string) => ({
    value: row.key,
    text: row.name,
    count,
    ...(row.outOfStep && { flag: "out of step" }),
  });
  const bothActions: Column["actions"] = (["a", "b"] as const)
    .filter((which) => writable(facts(which)))
    .map((which) => ({
      text: `Remove their songs from ${labelOfSide(which)}`,
      act: (ticked: string[]) => void onRemove(which, songsOfArtists(shown, which, ticked), artistNames(ticked)),
    }));
  el("compare-artist-lists").replaceChildren(
    column({ key: "artists-a", ticked: true, title: `Only in ${a}`, rows: groups.onlyA.map((r) => rowOf(r, songCount(r.a))), actions: differenceActions("a", "artists") }),
    column({ key: "artists-b", ticked: true, title: `Only in ${b}`, rows: groups.onlyB.map((r) => rowOf(r, songCount(r.b))), actions: differenceActions("b", "artists") }),
    column({
      // Removing from both is rarely meant: these start unticked.
      key: "artists-both",
      ticked: false,
      title: "In both",
      rows: groups.both.map((r) => ({ ...rowOf(r, `${r.a} · ${r.b}`) })),
      actions: bothActions,
    }),
  );
}

function songText(shown: ComparePlan, index: number): string {
  const song = shown.songs[index]!;
  return `${song.artist === undefined ? "" : `${song.artist} - `}${song.title}`;
}

function renderSongs(shown: ComparePlan): void {
  const [a, b] = shown.labels;
  const groups = songGroups(shown);
  const rows = (indexes: number[]) =>
    indexes.map((i) => {
      const track = shown.songs[i]?.a[0] ?? shown.songs[i]?.b[0];
      return { value: String(i), text: songText(shown, i), count: "", ...(track !== undefined && { track }) };
    });
  el("compare-song-lists").replaceChildren(
    column({ key: "songs-a", ticked: true, title: `Only in ${a}`, rows: rows(groups.onlyA), actions: differenceActions("a", "songs") }),
    column({ key: "songs-b", ticked: true, title: `Only in ${b}`, rows: rows(groups.onlyB), actions: differenceActions("b", "songs") }),
    column({ key: "songs-both", ticked: false, title: "In both", rows: rows(groups.both), actions: [] }),
  );
}

function renderVersions(shown: ComparePlan): void {
  const [a, b] = shown.labels;
  const node = el("compare-versions");
  node.textContent = "";
  if (shown.versions.length === 0) {
    const none = document.createElement("p");
    none.className = "hint";
    none.textContent = "No song is held in another version or quality.";
    node.appendChild(none);
    return;
  }
  const list = document.createElement("ul");
  /** The two songs a line speaks of: one set of buttons each (none for a song Qobuz cannot play). */
  const addButtons = (item: HTMLElement, ...tracks: Array<Track | undefined>): void => {
    const shownTracks = tracks.filter((t): t is Track => t !== undefined);
    for (const track of shownTracks) {
      const buttons = songButtons(track, () => shownTracks);
      if (buttons !== undefined) item.appendChild(buttons);
    }
  };
  const quality = (track: Track | undefined): string =>
    track?.bitDepth === undefined ? "" : `${track.bitDepth}-bit/${track.samplingRate ?? "?"} kHz`;
  for (const pair of shown.versions) {
    const item = document.createElement("li");
    if (pair.kind === "quality") {
      const song = shown.songs[pair.song]!;
      item.textContent = `${songText(shown, pair.song)}: ${quality(song.a[0])} in ${a}, ${quality(song.b[0])} in ${b} (better in ${pair.better === "a" ? a : b})`;
      addButtons(item, song.a[0], song.b[0]);
    } else {
      const version = (index: number, side: Which): string => shown.songs[index]![side][0]?.version ?? "original";
      item.textContent = `${songText(shown, pair.a)}: ${version(pair.a, "a")} in ${a}, ${version(pair.b, "b")} in ${b}`;
      addButtons(item, shown.songs[pair.a]?.a[0], shown.songs[pair.b]?.b[0]);
    }
    list.appendChild(item);
  }
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = "Listed only. Upgrade & repair replaces copies with better ones.";
  node.append(list, hint);
}

// ---- Writing -----------------------------------------------------------------

/** The songs a change adds and removes, as the dialog's review. */
function reviewBody(lines: { adds: string[]; removes: string[] }, to: string, from: string): HTMLElement[] {
  const part = (title: string, songs: string[]): HTMLElement[] => {
    if (songs.length === 0) {
      return [];
    }
    const head = document.createElement("p");
    head.textContent = title;
    const list = document.createElement("ul");
    list.className = "compare-review-list";
    for (const song of songs) {
      const item = document.createElement("li");
      item.textContent = song;
      list.appendChild(item);
    }
    return [head, list];
  };
  return [
    ...part(`Add to ${to} (${songCount(lines.adds.length)}):`, lines.adds),
    ...part(`Remove from ${from} (${songCount(lines.removes.length)}, every copy):`, lines.removes),
  ];
}

function sayDone(text: string): void {
  showError(el("compare-error"), undefined);
  showError(el("compare-result"), text);
}

/** Remove every copy of these songs from one side, then compare again. */
async function onRemove(from: Which, songs: number[], artists: string[]): Promise<void> {
  if (plan === undefined) {
    return;
  }
  const removal = removalOf(plan, from, songs);
  if (removal.entries.length === 0) {
    return;
  }
  const name = labelOfSide(from);
  const lines = reviewLines(plan, { remove: { from, songs } });
  const ok = await openDialog({
    title: `Remove ${songCount(lines.removes.length)} from ${name}?`,
    body: [
      ...(artists.length > 0 ? [`By ${artists.slice(0, 10).join(", ")}${artists.length > 10 ? ` and ${artists.length - 10} more` : ""}.`] : []),
      ...reviewBody(lines, name, name),
      "You can undo this in History.",
    ],
    confirm: "Remove",
    danger: true,
  });
  if (!ok) {
    return;
  }
  let removed = 0;
  try {
    removed = await removeNow(removal);
    sayDone(removed === 0 ? "Nothing was removed." : `Removed ${songCount(removed)} from ${name}. You can undo this in History.`);
  } catch (error) {
    showError(el("compare-error"), (error as Error).message);
  }
  // Whatever happened, the plan's entry ids are stale now.
  await afterWrite();
  try {
    if (removed > 0 && artists.length > 0) {
      await offerNeverList(
        neverOffer(settings(), { names: artists, patterns: [] }),
        (added) => sayDone(`${el("compare-result").textContent ?? ""} Added ${added} to your never-list.`.trim()),
        (message) => showError(el("compare-error"), message),
      );
    }
  } catch (error) {
    showError(el("compare-error"), (error as Error).message);
  }
}

async function removeNow(removal: { playlistId: PlaylistId; entries: readonly string[] }): Promise<number> {
  const { report } = await api<{ report: RemovalReport }>(
    "POST",
    "/api/compare/remove",
    { removal },
    serviceOf(removal.playlistId),
  );
  if (report.error !== undefined) {
    throw new Error(report.removed > 0 ? `Removed ${songCount(report.removed)}, then: ${report.error}` : report.error);
  }
  return report.removed;
}

/** Add these songs to one side (found on its service first when they are on another), then compare again. */
async function onAdd(to: Which, tracks: Track[], quiet = false): Promise<string | undefined> {
  const side = plan?.sides[to === "a" ? 0 : 1];
  if (plan === undefined || side?.type !== "playlist" || tracks.length === 0) {
    return undefined;
  }
  const target = side.playlistId;
  const service = serviceOf(target);
  const name = labelOfSide(to);
  if (!quiet) {
    const ok = await openDialog({
      title: `Add ${songCount(tracks.length)} to ${name}?`,
      body: [...reviewBody(reviewLines(plan, { add: tracks }), name, name), "You can undo this in History."],
      confirm: "Add",
    });
    if (!ok) {
      return undefined;
    }
  }
  try {
    let said: string;
    if (tracks.every((track) => serviceOf(track.id) === service)) {
      const result = await api<{ added: TrackId[] }>(
        "POST",
        "/api/commit",
        { tool: "compare", target: { type: "existing", playlistId: target }, trackIds: tracks.map((t) => t.id) },
        service,
      );
      said = `Added ${songCount(result.added.length)} to ${name}.`;
    } else {
      const picks = await reviewTransfer({ tracks }, service);
      if (picks === undefined) {
        return undefined;
      }
      said = `${describeTransfer(service, name, await sendPicks(service, { type: "existing", playlistId: target }, picks))}.`;
    }
    if (!quiet) {
      sayDone(said);
    }
    return said;
  } catch (error) {
    if (quiet) {
      throw error;
    }
    showError(el("compare-error"), (error as Error).message);
    return undefined;
  } finally {
    if (!quiet) {
      await afterWrite();
    }
  }
}

/** Make one side like the other: add what it lacks, then remove what only it has. */
async function onMakeLike(to: Which): Promise<void> {
  if (plan === undefined) {
    return;
  }
  const { add, remove } = makeLike(plan, to);
  const name = labelOfSide(to);
  const other = labelOfSide(to === "a" ? "b" : "a");
  const from: Which = to === "a" ? "b" : "a";
  const onlyHere = plan.songs.flatMap((song, i) => (song[from].length === 0 ? [i] : []));
  const lines = reviewLines(plan, { add, remove: { from: to, songs: onlyHere } });
  const ok = await openDialog({
    title: `Make ${name} like ${other}?`,
    body: [...reviewBody(lines, name, name), "The adds and the removals are each their own change in History, and can be undone."],
    confirm: "Make it so",
    danger: lines.removes.length > 0,
  });
  if (!ok) {
    return;
  }
  const said: string[] = [];
  try {
    if (add.length > 0) {
      const added = await onAdd(to, add, true);
      if (added === undefined && !add.every((t) => serviceOf(t.id) === serviceOf(remove.playlistId))) {
        // The transfer review was cancelled: nothing more.
        return;
      }
      if (added !== undefined) {
        said.push(added);
      }
    }
    if (remove.entries.length > 0) {
      const removed = await removeNow(remove);
      said.push(`Removed ${songCount(removed)} from ${name}.`);
    }
    sayDone(`${said.join(" ")} You can undo this in History.`);
  } catch (error) {
    showError(el("compare-error"), `${said.join(" ")} ${(error as Error).message}`.trim());
  } finally {
    await afterWrite();
  }
}

/**
 * After any write, done or not: the library's counts change, and the plan's
 * entry ids are stale, so the plan goes and the same two are compared again.
 */
async function afterWrite(): Promise<void> {
  const again = shownFrom;
  plan = undefined;
  render();
  void refreshLibrary();
  try {
    ({ playlists } = await api<{ playlists: ManagerPlaylist[] }>("GET", "/api/manager/playlists", undefined, "all"));
    fillSelect(el<HTMLSelectElement>("compare-a"), 0);
    fillSelect(el<HTMLSelectElement>("compare-b"), 1);
  } catch {
    // The old list will do for the pickers.
  }
  if (again !== undefined) {
    el<HTMLSelectElement>("compare-a").value = again[0];
    el<HTMLSelectElement>("compare-b").value = again[1];
  }
  await onResolve();
}
