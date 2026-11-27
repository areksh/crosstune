/**
 * Library health view: **Check my library** reads the service's library and
 * lists what wants tidying, a section per finding. Three findings have a fix
 * (a playlist of the favourite songs in no playlist, the mostly-saved albums
 * added to the favourites, the much-saved artists followed); the rest link to
 * the playlists. After a fix the check runs again. Everything is drawn as
 * text. DOM glue; the wording and decisions live in src/ui/health-view.ts and
 * the report in src/features/health.ts.
 */

import type { HealthReport } from "../../features/health.js";
import type { AlbumId, ArtistId, PlaylistId, TrackId } from "../../services/ids.js";
import {
  albumLine,
  applyBatch,
  canSaveOrphans,
  confirmQuestion,
  FINDINGS,
  followHint,
  headline,
  moreLine,
  ORPHANS_NOT_OFFERED,
  sectionTitle,
  twinLine,
  unreadLine,
  type FindingKey,
} from "../../ui/health-view.js";
import { routeHash } from "../../ui/routes.js";
import { songLine } from "../../ui/song-line.js";
import { api, type Playlist } from "../api.js";
import { openDialog } from "../dialog.js";
import { el, showError } from "../dom.js";
import { combineOn } from "../library.js";

let request = 0;

/** Wire up the health view. Call once on load. */
export function initHealthView(): void {
  el("health-run").addEventListener("click", () => {
    showError(el("health-result"), undefined);
    void run();
  });
}

async function run(): Promise<void> {
  const button = el<HTMLButtonElement>("health-run");
  const mine = (request += 1);
  showError(el("health-error"), undefined);
  button.disabled = true;
  el("health-headline").textContent = "Counting...";
  el("health-body").setAttribute("aria-busy", "true");
  try {
    const report = await api<HealthReport>("POST", "/api/health", {});
    if (mine === request) {
      render(report);
    }
  } catch (error) {
    if (mine === request) {
      el("health-headline").textContent = "";
      el("health-body").textContent = "";
      showError(el("health-unread"), undefined);
      showError(el("health-error"), (error as Error).message);
    }
  } finally {
    if (mine === request) {
      button.disabled = false;
      el("health-body").removeAttribute("aria-busy");
    }
  }
}

function render(report: HealthReport): void {
  el("health-headline").textContent = headline(report);
  const unread = el("health-unread");
  unread.textContent = "";
  unread.hidden = report.unread.length === 0;
  if (report.unread.length > 0) {
    unread.append(unreadLine(report.unread));
    const names = document.createElement("ul");
    for (const one of report.unread) {
      const item = document.createElement("li");
      item.textContent = one.name;
      names.appendChild(item);
    }
    unread.appendChild(names);
  }
  const body = el("health-body");
  body.textContent = "";
  for (const key of FINDINGS) {
    if (report[key].total > 0) {
      body.appendChild(section(report, key));
    }
  }
}

function section(report: HealthReport, key: FindingKey): HTMLElement {
  const node = document.createElement("section");
  node.className = "stats-section health-section";
  const finding = report[key];
  const title = document.createElement("h2");
  title.textContent = sectionTitle(key, finding.total);
  const list = document.createElement("ul");
  list.className = "health-list";
  for (const row of rows(report, key)) {
    const item = document.createElement("li");
    item.append(...row);
    list.appendChild(item);
  }
  node.append(title, list);
  const more = moreLine(finding.total, finding.items.length);
  if (more !== "") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = more;
    node.appendChild(hint);
  }
  const fix = fixFor(report, key);
  if (fix !== undefined) {
    node.appendChild(fix);
  }
  return node;
}

/** What each item of a finding shows, as nodes (text, or a link to a playlist). */
function rows(report: HealthReport, key: FindingKey): (string | Node)[][] {
  switch (key) {
    case "orphans":
      return report.orphans.items.map((one) => [songLine(one)]);
    case "partAlbums":
      return report.partAlbums.items.map((one) => [albumLine(one)]);
    case "quietArtists":
      return report.quietArtists.items.map((one) => [one.name]);
    case "unfollowedArtists":
      return report.unfollowedArtists.items.map((one) => [`${one.name}: ${count(one.saved, "song")}`]);
    case "doubleAlbums":
      return report.doubleAlbums.items.map((one) => [
        `${one.artist} -- ${one.title}: ${one.editions
          .map((edition) => [edition.version, edition.releaseDate?.slice(0, 4)].filter((part) => part !== undefined).join(", "))
          .map((text) => (text === "" ? "standard" : text))
          .join(" and ")}`,
      ]);
    case "emptyPlaylists":
      return report.emptyPlaylists.items.map((one) => [playlistLink(one.id, one.name)]);
    case "twinPlaylists":
      return report.twinPlaylists.items.map((one) => {
        const compare = document.createElement("a");
        compare.href = routeHash({ kind: "new", tool: "combine" });
        compare.textContent = "Compare in Combine";
        compare.addEventListener("click", (event) => {
          event.preventDefault();
          combineOn([one.a.id, one.b.id]);
        });
        return [twinLine(one), " ", playlistLink(one.a.id, `Open ${one.a.name}`), " ", playlistLink(one.b.id, `Open ${one.b.name}`), " ", compare];
      });
  }
}

function playlistLink(id: PlaylistId, text: string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = routeHash({ kind: "playlist", id });
  link.textContent = text;
  return link;
}

function fixFor(report: HealthReport, key: FindingKey): HTMLElement | undefined {
  if (key === "orphans") {
    return canSaveOrphans(report) ? orphansControls(report.orphans.trackIds) : note(ORPHANS_NOT_OFFERED);
  }
  if (key === "partAlbums") {
    return applyControls("Add these albums to my favourites", "albums", report.partAlbums.albumIds, "", (ids) => ({
      type: "favourite-albums",
      albumIds: ids,
    }));
  }
  if (key === "unfollowedArtists") {
    return applyControls(
      "Follow these artists",
      "artists",
      report.unfollowedArtists.artistIds,
      followHint(report.unfollowedArtists.items),
      (ids) => ({ type: "follow-artists", artistIds: ids }),
    );
  }
  return undefined;
}

function note(text: string): HTMLElement {
  const node = document.createElement("p");
  node.className = "hint";
  node.textContent = text;
  return node;
}

/** The existing save controls: a name, a public tick and a button, through /api/commit. */
function orphansControls(trackIds: readonly TrackId[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "health-save";
  const nameField = document.createElement("label");
  nameField.className = "field field-inline";
  const label = document.createElement("span");
  label.textContent = "Name";
  const name = document.createElement("input");
  name.type = "text";
  name.value = "Favourites in no playlist";
  nameField.append(label, name);
  const publicTick = document.createElement("label");
  publicTick.className = "checkbox";
  const isPublic = document.createElement("input");
  isPublic.type = "checkbox";
  publicTick.append(isPublic, " Public");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Create playlist";
  const error = document.createElement("p");
  error.className = "error";
  error.hidden = true;
  const result = document.createElement("p");
  result.className = "result";
  result.hidden = true;
  button.addEventListener("click", () => {
    void (async () => {
      showError(error, undefined);
      showError(result, undefined);
      const text = name.value.trim();
      if (text === "") {
        showError(error, "Enter a name for the new playlist.");
        return;
      }
      button.disabled = true;
      button.textContent = "Saving...";
      try {
        const done = await api<{ playlist?: Playlist; added: TrackId[] }>("POST", "/api/commit", {
          tool: "health",
          target: { type: "new", name: text, isPublic: isPublic.checked },
          trackIds,
        });
        showError(result, `Created "${done.playlist?.name ?? text}" with ${count(done.added.length, "song")}.`);
      } catch (failure) {
        showError(error, (failure as Error).message);
      } finally {
        button.disabled = false;
        button.textContent = "Create playlist";
      }
    })();
  });
  box.append(nameField, publicTick, button, error, result);
  return box;
}

/** A one-click fix: asks first, sends at most one batch, then checks again. */
function applyControls<T extends AlbumId | ArtistId>(
  text: string,
  noun: "albums" | "artists",
  ids: readonly T[],
  hintText: string,
  body: (ids: T[]) => object,
): HTMLElement {
  const box = document.createElement("div");
  box.className = "health-save";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.disabled = ids.length === 0;
  const error = document.createElement("p");
  error.className = "error";
  error.hidden = true;
  button.addEventListener("click", () => {
    void (async () => {
      showError(error, undefined);
      const batch = applyBatch(ids);
      const ok = await openDialog({
        title: text,
        body: [confirmQuestion(noun, batch.send.length)],
        confirm: noun === "albums" ? "Add" : "Follow",
      });
      if (!ok) {
        return;
      }
      button.disabled = true;
      try {
        const { added } = await api<{ added: number }>("POST", "/api/health/apply", body(batch.send));
        showError(el("health-result"), batch.resultLine(added, noun));
      } catch (failure) {
        button.disabled = false;
        showError(error, (failure as Error).message);
        return;
      }
      await run();
    })();
  });
  box.append(button);
  if (hintText.trim() !== "") {
    box.append(note(hintText.trim()));
  }
  box.append(error);
  return box;
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
}
