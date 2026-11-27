/**
 * Split view: one playlist, or a service's favourites, into several new playlists.
 *
 * Flow: choose a way of splitting and Preview; the parts come back to be
 * ticked and renamed; Save makes one playlist for each ticked part. The source
 * is the route's (the tool is hosted), and every request goes to its service.
 * Any change to the way of splitting clears the preview, so what is saved is
 * always what was last previewed. DOM glue; the planning is in
 * src/features/split.ts and what is decided here is in src/ui/split-view.ts.
 */

import { serviceOf, type PlaylistId, type TrackId } from "../../services/ids.js";
import { CONFIRM_PARTS, SPLIT_WAYS, type SplitBy, type SplitPlan, type SplitResult } from "../../features/split.js";
import { parseRoute } from "../../ui/routes.js";
import { byFrom, partLine, saveLabel, unknownLine, wayLabel } from "../../ui/split-view.js";
import { api } from "../api.js";
import { openDialog } from "../dialog.js";
import { el, showError } from "../dom.js";
import { refreshLibrary } from "../library.js";
import { isViewShown } from "../route-state.js";

let plan: SplitPlan | undefined;
let request = 0;

interface Chosen {
  source: { type: "favourites" } | { type: "playlist"; playlistId: PlaylistId };
  service: ReturnType<typeof serviceOf>;
}

/** The route's source, with the service it is on; undefined off a Split route. */
function chosen(): Chosen | undefined {
  const route = parseRoute(location.hash);
  if (route.kind === "playlist" && route.tool === "split") {
    return { source: { type: "playlist", playlistId: route.id }, service: serviceOf(route.id) };
  }
  if (route.kind === "favourites" && route.tool === "split") {
    return { source: { type: "favourites" }, service: route.service };
  }
  return undefined;
}

/** Wire up the split view. Call once on load. */
export function initSplitView(): void {
  const way = el<HTMLSelectElement>("split-way");
  for (const value of SPLIT_WAYS) {
    way.appendChild(new Option(wayLabel(value), value));
  }
  showFields();
  for (const id of ["split-way", "split-top", "split-rest", "split-minutes", "split-tracks", "split-template"]) {
    el(id).addEventListener("change", () => {
      showFields();
      clearPreview();
    });
    el(id).addEventListener("input", clearPreview);
  }
  el("split-resolve").addEventListener("click", () => void onResolve());
  el("split-commit").addEventListener("click", () => void onCommit());
  // Another source is another preview.
  window.addEventListener("hashchange", () => {
    if (isViewShown("split")) {
      clearPreview();
    }
  });
}

function showFields(): void {
  const value = el<HTMLSelectElement>("split-way").value;
  el("split-top-field").hidden = value !== "artist";
  el("split-rest-field").hidden = value !== "artist";
  el("split-minutes-field").hidden = value !== "length";
  el("split-tracks-field").hidden = value !== "count";
}

function clearPreview(): void {
  request += 1;
  plan = undefined;
  el("split-review").hidden = true;
  el("split-parts").textContent = "";
  showError(el("split-resolve-error"), undefined);
  showError(el("split-commit-error"), undefined);
  showError(el("split-commit-result"), undefined);
  showError(el("split-failed"), undefined);
}

function readBy(): SplitBy {
  return byFrom({
    way: el<HTMLSelectElement>("split-way").value,
    top: el<HTMLInputElement>("split-top").value,
    rest: el<HTMLInputElement>("split-rest").checked,
    minutes: el<HTMLInputElement>("split-minutes").value,
    tracks: el<HTMLInputElement>("split-tracks").value,
  });
}

async function onResolve(): Promise<void> {
  const errorNode = el("split-resolve-error");
  clearPreview();
  const where = chosen();
  if (where === undefined) {
    return;
  }
  let by: SplitBy;
  try {
    by = readBy();
  } catch (error) {
    showError(errorNode, (error as Error).message);
    return;
  }
  const template = el<HTMLInputElement>("split-template").value.trim();
  const button = el<HTMLButtonElement>("split-resolve");
  const mine = request;
  button.disabled = true;
  button.textContent = "Previewing...";
  try {
    const result = await api<SplitPlan>(
      "POST",
      "/api/split/resolve",
      { source: where.source, by, ...(template !== "" && { template }) },
      where.service,
    );
    if (mine === request) {
      plan = result;
      render(result);
    }
  } catch (error) {
    if (mine === request) {
      showError(errorNode, (error as Error).message);
    }
  } finally {
    button.disabled = false;
    button.textContent = "Preview";
  }
}

interface Row {
  tick: HTMLInputElement;
  name: HTMLInputElement;
  trackIds: TrackId[];
}

let rows: Row[] = [];

function render(result: SplitPlan): void {
  el("split-review").hidden = false;
  const say = (id: string, text: string | undefined): void => showError(el(id), text);
  say("split-note", result.note);
  say("split-unknown", result.unknown > 0 ? unknownLine(result.by, result.unknown) : undefined);
  say("split-left-out", result.leftOut > 0 ? `${result.leftOut} songs by other artists are left out.` : undefined);
  const list = el("split-parts");
  list.textContent = "";
  rows = result.parts.map((part) => {
    const item = document.createElement("li");
    item.className = "split-part";
    const tick = document.createElement("input");
    tick.type = "checkbox";
    tick.checked = true;
    tick.setAttribute("aria-label", `Create ${part.label}`);
    const name = document.createElement("input");
    name.type = "text";
    name.value = part.name;
    name.setAttribute("aria-label", `Name for ${part.label}`);
    const line = document.createElement("span");
    line.className = "hint";
    line.textContent = partLine(part);
    item.append(tick, name, line);
    list.appendChild(item);
    tick.addEventListener("change", update);
    name.addEventListener("input", update);
    return { tick, name, trackIds: part.trackIds };
  });
  el("split-commit").hidden = result.parts.length === 0;
  el("split-public").closest("label")!.hidden = result.parts.length === 0;
  update();
}

/** The count, the save button and the reason it may be off. */
function update(): void {
  const ticked = rows.filter((row) => row.tick.checked);
  const unnamed = ticked.some((row) => row.name.value.trim() === "");
  const button = el<HTMLButtonElement>("split-commit");
  button.textContent = saveLabel(ticked.length);
  button.disabled = ticked.length === 0 || unnamed;
  el("split-count").textContent = `${ticked.length} of ${rows.length} ticked`;
  showError(el("split-hint"), unnamed ? "Every playlist needs a name." : undefined);
}

async function onCommit(): Promise<void> {
  const where = chosen();
  const ticked = rows.filter((row) => row.tick.checked);
  if (where === undefined || ticked.length === 0) {
    return;
  }
  const errorNode = el("split-commit-error");
  const resultNode = el("split-commit-result");
  showError(errorNode, undefined);
  showError(resultNode, undefined);
  showError(el("split-failed"), undefined);
  if (
    ticked.length > CONFIRM_PARTS &&
    !(await openDialog({
      title: `Create ${ticked.length} playlists?`,
      body: ["Each is a new playlist on your account. They can be undone together from History."],
      confirm: saveLabel(ticked.length),
      cancel: "Cancel",
    }))
  ) {
    return;
  }
  const button = el<HTMLButtonElement>("split-commit");
  const mine = request;
  button.disabled = true;
  button.textContent = "Saving...";
  try {
    const result = await api<SplitResult>(
      "POST",
      "/api/split/commit",
      {
        parts: ticked.map((row) => ({ name: row.name.value, trackIds: row.trackIds })),
        isPublic: el<HTMLInputElement>("split-public").checked,
      },
      where.service,
    );
    void refreshLibrary();
    if (mine !== request) {
      return;
    }
    const n = result.made.length;
    showError(resultNode, `Created ${n} playlist${n === 1 ? "" : "s"}.`);
    const failed = el("split-failed");
    failed.textContent = "";
    for (const part of result.failed) {
      const item = document.createElement("li");
      item.textContent =
        part.playlistId === undefined
          ? `Could not create "${part.name}": ${part.error}`
          : `"${part.name}" was created but could not be filled: ${part.error}`;
      failed.appendChild(item);
    }
    failed.hidden = result.failed.length === 0;
    // Saved: pressing it again would make the same playlists twice.
    button.textContent = saveLabel(0);
    return;
  } catch (error) {
    showError(errorNode, (error as Error).message);
  }
  button.disabled = false;
  update();
}
