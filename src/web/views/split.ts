/**
 * Split view: one playlist, or a service's favourites, into several new playlists.
 *
 * Flow: choose a way of splitting and Preview; the parts come back to be
 * ticked and renamed; Save makes one playlist for each ticked part. The source
 * is the route's (the tool is hosted), and every request goes to its service.
 * Any change to the way of splitting clears the preview, so what is saved is
 * always what was last previewed. After a save a row made is marked, linked
 * and never sent again; Save offers only the rows never created (afterSave and
 * toSend decide which). DOM glue; the planning is in
 * src/features/split.ts and what is decided here is in src/ui/split-view.ts.
 */

import { serviceOf, type PlaylistId, type TrackId } from "../../services/ids.js";
import { CONFIRM_PARTS, SPLIT_WAYS, type SplitBy, type SplitPlan, type SplitResult } from "../../features/split.js";
import { parseRoute, routeHash } from "../../ui/routes.js";
import {
  afterSave,
  byFrom,
  leftOutLine,
  notCopiedLine,
  partLine,
  saveLabel,
  toSend,
  unknownLine,
  wayLabel,
  type RowSaved,
} from "../../ui/split-view.js";
import { api } from "../api.js";
import { openDialog } from "../dialog.js";
import { el, showError } from "../dom.js";
import { refreshLibrary } from "../library.js";

let plan: SplitPlan | undefined;
let request = 0;
/** A save is in flight: Save stays off whatever is ticked meanwhile. */
let saving = false;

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
  item: HTMLLIElement;
  tick: HTMLInputElement;
  name: HTMLInputElement;
  trackIds: TrackId[];
  saved: RowSaved;
}

let rows: Row[] = [];

function render(result: SplitPlan): void {
  el("split-review").hidden = false;
  const say = (id: string, text: string | undefined): void => showError(el(id), text);
  say("split-note", result.note);
  say("split-unknown", result.unknown > 0 ? unknownLine(result.by, result.unknown) : undefined);
  say("split-left-out", result.leftOut > 0 ? leftOutLine(result.leftOut) : undefined);
  say("split-not-copied", result.notCopied > 0 ? notCopiedLine(result.notCopied) : undefined);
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
    name.maxLength = 200;
    name.value = part.name;
    name.setAttribute("aria-label", `Name for ${part.label}`);
    const line = document.createElement("span");
    line.className = "hint";
    line.textContent = partLine(part);
    item.append(tick, name, line);
    list.appendChild(item);
    tick.addEventListener("change", update);
    name.addEventListener("input", update);
    return { item, tick, name, trackIds: part.trackIds, saved: { kind: "todo" } };
  });
  el("split-commit").hidden = result.parts.length === 0;
  el("split-public").closest("label")!.hidden = result.parts.length === 0;
  update();
}

/** What Save would send now: only rows never made (toSend decides). */
function sendable(): ReturnType<typeof toSend> {
  return toSend(rows.map((row) => ({ saved: row.saved, ticked: row.tick.checked, name: row.name.value })));
}

/** The count, the save button and the reason it may be off. */
function update(): void {
  const state = sendable();
  const button = el<HTMLButtonElement>("split-commit");
  if (!saving) {
    button.textContent = state.label;
    button.disabled = state.disabled;
  }
  el("split-count").textContent = `${state.send.length} of ${rows.length} ticked`;
  showError(el("split-hint"), state.unnamed ? "Every playlist needs a name." : undefined);
}

/** Show a row as afterSave left it: a made or unfilled one is unticked, off and linked. */
function showSaved(row: Row): void {
  const saved = row.saved;
  if (saved.kind === "todo") {
    return;
  }
  row.tick.checked = false;
  row.tick.disabled = true;
  row.name.disabled = true;
  const link = document.createElement("a");
  link.href = routeHash({ kind: "playlist", id: saved.playlistId });
  link.className = "split-made";
  link.textContent = saved.name;
  row.name.replaceWith(link);
  const status = document.createElement("span");
  if (saved.kind === "made") {
    status.className = "hint";
    status.textContent = "Created";
  } else {
    status.className = "error";
    status.textContent = `"${saved.name}" was created but could not be filled: ${saved.error}`;
  }
  row.item.appendChild(status);
}

async function onCommit(): Promise<void> {
  const where = chosen();
  const state = sendable();
  if (where === undefined || saving || state.disabled) {
    return;
  }
  const ticked = state.send.map((index) => rows[index]!);
  // The names as sent: what the result is matched by, whatever is typed meanwhile.
  const sent = new Map(ticked.map((row) => [row, row.name.value]));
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
  saving = true;
  button.disabled = true;
  button.textContent = "Saving...";
  try {
    const result = await api<SplitResult>(
      "POST",
      "/api/split/commit",
      {
        parts: ticked.map((row) => ({ name: sent.get(row)!, trackIds: row.trackIds })),
        isPublic: el<HTMLInputElement>("split-public").checked,
      },
      where.service,
    );
    void refreshLibrary();
    if (mine !== request) {
      return;
    }
    const next = afterSave(
      rows.map((row) => ({ saved: row.saved, ...(sent.has(row) && { sent: sent.get(row)! }) })),
      result,
    );
    rows.forEach((row, index) => {
      const was = row.saved.kind;
      row.saved = next[index]!;
      // Marked once, when it is first made.
      if (was === "todo") {
        showSaved(row);
      }
    });
    const n = result.made.length;
    showError(resultNode, `Created ${n} playlist${n === 1 ? "" : "s"}.`);
    // Those made but not filled are said on their rows.
    const notCreated = result.failed.filter((part) => part.playlistId === undefined);
    const failed = el("split-failed");
    failed.textContent = "";
    for (const part of notCreated) {
      const item = document.createElement("li");
      item.textContent = `Could not create "${part.name}": ${part.error}`;
      failed.appendChild(item);
    }
    failed.hidden = notCreated.length === 0;
  } catch (error) {
    showError(errorNode, (error as Error).message);
  } finally {
    saving = false;
    // Also after a newer preview took the rows' place: the button is then its.
    update();
  }
}
